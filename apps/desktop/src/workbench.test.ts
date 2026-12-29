import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { Icons } from "./icons.ts";
import { defineKeystavePlugin, KeystavePluginHost, type PluginHostEnvironment } from "./pluginSystem.ts";
import { resetCanvasViewHostForTest } from "./workbench/canvasView/viewHost.ts";
import { hooks } from "./workbench/core/hooks.ts";
import { SIDEBAR_DEFAULT_WIDTH } from "./workbench/core/hudModels.ts";
import {
  HOST_REVISIONS_CHANGED_EVENT,
  listenHostRevisionsChanged,
  syncSnapshotOnHostRevisions,
  WORKBENCH_IPC_COMMANDS,
} from "./workbench/core/ipc.ts";
import {
  WORKBENCH_STATE_DOMAIN_KEYS,
  WorkbenchState,
  resetCanvasFrameHoverState,
  resetEditorDocumentState,
  wb,
} from "./workbench/core/state.ts";
import { buildMoveSourceEntryPayload } from "./workbench/sidebar/fileTreeModel.ts";
import { syncUnifiedToolbarDropdownUi } from "./workbench/toolbar/toolbarUi.ts";

import {
  HUMANISTIC_PROJECT_MODES,
  KeystaveCameraRig3D,
  KeystavePiAgentRuntime,
  applyCreateProjectModeSelection,
  switchCreateProjectThemeTab,
  buildNestedSourceTree,
  canMoveSourceEntryToDir,
  collectAncestorSourceDirs,
  computeHorizontalWheelTranslation,
  computeMarkdownLineDiff,
  computeNodeBranchFocusProfile,
  computeNodeCanvasLayerRank,
  computeActiveSpotlightSet,
  computeProjectSpatialLayout,
  computeRayAabbSlabInterval,
  computeSnapshotUiDigest,
  computeWhatIfSwimlaneOffsets,
  extractNodeIdAtCursorLine,
  flattenVisibleSourceTree,
  isVolumetric3DLayoutAlgo,
  isVolumetric3DSceneActive,
  isVolumetric3DViewPreset,
  parseSourceCitationSpec,
  reassembleMarkdownFrontmatterAndBody,
  resolveActiveTerritorySpotlightId,
  resolveCanvasBackgroundDragKind,
  resolveChineseNodeTypeLabel,
  resolveEnglishNodeTypeLabel,
  resolveKeystaveEditorCompletions,
  resolveMutationBeforeAfterMarkdown,
  resolveNodeLayerAltitudeZ,
  resolveNodeTypeLabel,
  resolveWhatIfBranchesByPivot,
  resolveWhatIfBranchVisualToken,
  scanKeystaveLineTokens,
  setActiveEditorDomainMode,
  setActiveEditorLang,
  shouldExpandNodeDetailCard,
  shouldShowNodeInBranchView,
  splitMarkdownFrontmatterAndBody,
  stepWhatIfViewState,
  validateInlineTreeEntryName,
  WHAT_IF_BRANCH_PALETTES,
} from "./index.ts";
import {
  buildByokModelOptions,
  byokCatalogKey,
  byokDraftKey,
  describeByokConnectionTest,
  describeByokHostError,
  describeByokModelList,
  filterByokModelOptions,
  formatContextWindow,
  formatSecretStorageLabel,
  isByokReady,
  isValidByokEnvVarName,
  resolveByokApiKeyPlaceholder,
} from "./workbench/settings/byokModel.ts";
import {
  buildMcpClientSnippet,
  buildMcpSelfCheckRpc,
  MCP_CLIENT_SPECS,
  summarizeMcpSelfCheck,
  isLightweightMcpMode,
  resolveMcpWorkspaceVaultPath,
} from "./workbench/tray/trayModel.ts";
import { KEYSTAVE_VAULT_PROMPT } from "./workbench/agent/agentInteractions.ts";
import { I18N } from "./workbench/core/i18n.ts";

// The HUD markup and modular CSS Tauri serves. Markup tests assert against `index.html` directly;
// CSS tests assert against `src/styles/*.css`; attributes the runtime derives from a snapshot are
// tested through the pure functions that derive them.
const INDEX_HTML = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const WORKBENCH_CSS = readFileSync(new URL("./styles/index.css", import.meta.url), "utf8")
  .split("\n")
  .flatMap((line) => {
    const m = /^@import\s+"\.\/([^"]+)";/.exec(line.trim());
    return m ? [readFileSync(new URL(`./styles/${m[1]}`, import.meta.url), "utf8")] : [];
  })
  .join("\n");

test("Obsidian 1.5+ Properties parser splits YAML frontmatter and reassembles losslessly", () => {
  const sampleMd = [
    "---",
    "case_id: 2025-w-partnership",
    'title: "2025 W 合伙立项与止损复盘"',
    "mode: decision_os",
    "track: Core-Business",
    "tags: [partnership, postmortem]",
    "status: active",
    'summary: "演示双时态非破坏性证伪"',
    "---",
    "",
    "# 立项与尽调脉络",
    "",
    "- [fact] #f-101 @2026-06-17 @W女士 签署合作意向书",
  ].join("\n");

  const split = splitMarkdownFrontmatterAndBody(sampleMd);
  assert.ok(split.rawFrontmatterBlock.startsWith("---\n"));
  assert.equal(split.properties.case_id, "2025-w-partnership");
  assert.equal(split.title, "2025 W 合伙立项与止损复盘");
  assert.equal(split.properties.mode, "decision_os");
  assert.equal(Array.isArray(split.properties.tags), true);
  assert.equal((split.properties.tags as string[]).join(","), "partnership,postmortem");
  assert.equal(split.frontmatterLineCount, 10);
  assert.ok(split.bodyMarkdown.includes("# 立项与尽调脉络"));

  const roundTrip = reassembleMarkdownFrontmatterAndBody(split.rawFrontmatterBlock, split.bodyMarkdown);
  assert.equal(roundTrip, sampleMd);
});

test("CodeMirror 6 Live-Preview scanner tokenizes Keystave pills and resolves cursor node ID", () => {
  const line = "- [note] #n-301 (falsified @2026-06-26) @2026-06-18 @W女士 假说内容";
  const tokens = scanKeystaveLineTokens(line, 0);

  const kinds = tokens.map((t) => t.kind);
  assert.ok(kinds.includes("node_type"));
  assert.ok(kinds.includes("node_id"));
  assert.ok(kinds.includes("status_falsified"));
  assert.ok(kinds.includes("date_tag"));
  assert.ok(kinds.includes("entity_tag"));

  const edgeLine = "  ! falsifies: #n-301";
  const edgeTokens = scanKeystaveLineTokens(edgeLine, 0);
  assert.ok(edgeTokens.some((t) => t.kind === "edge_negative"));

  const sampleDoc = [
    "# Case Title",
    "- [fact] #f-101 @2026-06-17 @W女士 初始事实",
    "  -> links: #prin-001",
    "- [decision] #d-401 (stale) @2026-06-19 决策内容",
  ].join("\n");

  assert.equal(extractNodeIdAtCursorLine(sampleDoc, 2), "#f-101");
  assert.equal(extractNodeIdAtCursorLine(sampleDoc, 3), "#f-101");
  assert.equal(extractNodeIdAtCursorLine(sampleDoc, 4), "#d-401");
});

test("index.html HUD has the unified Preview/Canvas toggle, progressive Document Drawer, two-layer bottom dock, and settings panes", async () => {
  const html = INDEX_HTML;

  assert.ok(html.includes('href="/workbench-bundle.css"'));
  assert.ok(html.includes("ks-left-sidebar"));
  assert.ok(html.includes("ks-graph-pane"));

  // 1. Unified 2-Tab Stage Toggle (Canvas | Chat (default)), brand logo placeholder `Keystave`, persistent top-right drawer toggle button, & real-width Content Container drawer
  assert.ok(html.includes('id="brand-logo"'));
  assert.ok(html.includes("Keystave"));
  assert.ok(html.includes('data-active-stage-tab="agent"'));
  assert.ok(html.includes('data-stage-toggle="canvas"'));
  assert.ok(html.includes('data-stage-toggle="agent"'));
  assert.equal(html.includes('id="stage-toggle-preview"'), false, "Top bar Docs tab is removed");
  assert.ok(html.includes('<span data-i18n="top.stageCanvas">画布</span>'));
  assert.ok(html.includes('<span data-i18n="top.stageAgent">对话</span>'));
  assert.ok(
    html.indexOf('id="stage-toggle-canvas"') < html.indexOf('id="stage-toggle-agent"'),
    "Stage tabs must be ordered: 画布 | 对话",
  );
  assert.equal(html.includes('id="open-cmdk-btn"'), false);
  assert.equal(html.includes('id="save-status-badge"'), false, "Top bar sync status badge is removed");
  assert.equal(html.includes('id="save-status-text"'), false);
  assert.ok(html.includes('data-topbar-layout="in-flow-grid-centered"'));
  assert.ok(html.includes("topbar-center"));
  assert.match(html, /id="organizer-status-host" data-react-island="organizer-status"><\/div>\s*<div class="ribbon-icon" id="ribbon-settings-btn"/);
  assert.equal(html.match(/id="organizer-status-host"/g)?.length, 1);
  assert.ok(html.includes('data-mgc="mgc_cube_line"'));
  assert.ok(html.includes('data-mgc="mgc_document_2_line"'));
  assert.ok(html.includes('id="toggle-right-drawer-btn"'));
  assert.ok(html.includes('data-drawer-open="true"'));
  assert.ok(html.includes('data-mgc="mgc_layout_right_line"'));
  assert.ok(html.includes("canvas-doc-drawer"));
  assert.ok(html.includes('data-drawer-state="expanded"'));
  assert.ok(html.includes('data-drawer-layout="real-width-content-drawer"'));
  assert.ok(html.includes('data-expand-trigger="hover-plus-click"'));
  assert.ok(html.includes('data-drawer-resizable="300-920"'));
  assert.ok(html.includes('data-drawer-resize-snap="expand@360,collapse@300,tuck@48"'));
  assert.ok(html.includes('data-drawer-grip="faded-expanded-hover-reveal"'));
  assert.ok(html.includes('data-drawer-dismiss="esc,canvas-background-click,cmd-k-toggle,grip-click"'));

  // 2. Zero-gradient Chronograph timeline transport controls
  assert.ok(html.includes('data-timeline-gradients="none"'));
  assert.ok(html.includes('data-timeline-action="play-toggle"'));

  // 3. 3D theme models and edge shadows on the graph pane
  assert.ok(html.includes('data-3d-theme-models="cosmos,sky,metropolis,oasis,studio"'));
  assert.ok(html.includes('data-3d-edge-shadow="none"'));

  // 4. Sidebar hover tooltip, full-bleed preview stage, bottom settings modal, 4 layout algorithms, soft camera-reactive edges, and compact mutation log
  assert.ok(html.includes('id="ks-sidebar-tooltip"'));
  assert.ok(
    html.includes(
      'id="sidebar-panel-entities" data-tab-panel="entities" data-react-island="sidebar-entities" hidden',
    ),
  );
  assert.equal(
    html.includes('id="sidebar-entity-list"'),
    false,
    "Single markup source (PIT-02): #sidebar-entity-list lives only in SidebarEntitiesIsland.tsx",
  );
  const entitiesIslandMarkup = readFileSync(
    new URL("./workbench/ui/SidebarEntitiesIsland.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(entitiesIslandMarkup.includes('id="sidebar-entity-list"'));
  assert.ok(
    html.includes(
      'id="sidebar-panel-mutations" data-tab-panel="mutations" data-react-island="sidebar-mutations" hidden',
    ),
  );
  assert.equal(
    html.includes('id="sidebar-mutation-list"'),
    false,
    "Single markup source (PIT-02): #sidebar-mutation-list lives only in SidebarMutationsIsland.tsx",
  );
  const mutationsIslandMarkup = readFileSync(
    new URL("./workbench/ui/SidebarMutationsIsland.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(mutationsIslandMarkup.includes('id="sidebar-mutation-list"'));

  // 5. Unified hover-droplist + click-to-cycle buttons for View Mode, Layout & External Theme Switcher, removed bottom-left card preview, tilted ground-plane 2.5D territories, free node drag auto-save, and single-node hover lift vs selection-only chain highlight
  assert.ok(html.includes('id="view-mode-dropdown-wrap"'));
  assert.ok(html.includes('id="view-mode-cycle-btn"'));
  assert.ok(html.includes('id="view-mode-droplist-menu"'));
  assert.ok(html.includes('id="layout-dropdown-wrap"'));
  assert.ok(html.includes('id="layout-cycle-btn"'));
  assert.ok(html.includes('id="layout-droplist-menu"'));
  assert.ok(html.includes('id="layout-spacing-section"'));
  assert.ok(html.includes('id="layout-spacing-group"'));
  assert.ok(html.includes('id="theme-dropdown-wrap"'));
  assert.ok(html.includes('id="theme-cycle-btn"'));
  assert.ok(html.includes('id="theme-droplist-menu"'));
  assert.ok(html.includes('data-click-action="cycle-theme"'));
  assert.ok(html.includes('data-3d-node-meshes="prebuilt-indexed-polyhedra"'));
  assert.equal(html.includes('id="settings-theme-select"'), false);
  // Standalone `#reset-dragged-positions-btn` is removed; clicking an already-selected layout option resets positions
  assert.equal(html.includes('id="reset-dragged-positions-btn"'), false);
  assert.ok(html.includes('data-active-reclick="reset-positions"'));
  assert.equal(html.includes("canvas-node-inspector"), false);

  // 6. Docked Right-Container AI Agent Panel (`助理 | 文档`, Agent-first default) & External MCP Activity / Settings
  assert.ok(html.includes('data-right-view="agent"'));
  assert.ok(html.includes('data-right-view-btn="agent"'));
  assert.ok(html.includes('data-right-view-btn="doc"'));
  assert.ok(
    html.indexOf('data-right-view-btn="agent"') < html.indexOf('data-right-view-btn="doc"'),
    "Drawer tabs must be ordered: 助理 | 文档",
  );
  assert.equal(html.includes('id="agent-subview-seg"'), false);
  assert.equal(html.includes('id="agent-activity-view"'), false);
  assert.ok(html.includes('id="ribbon-mutations-unread-dot"'));
  const agentLaunchpadMarkup = readFileSync(
    new URL("./workbench/ui/AgentLaunchpadIsland.tsx", import.meta.url),
    "utf8",
  );
  assert.equal(html.includes('id="agent-quick-confirm-popover"'), false);
  assert.ok(agentLaunchpadMarkup.includes('className="ap-quick-provider-slider"'));
  assert.ok(agentLaunchpadMarkup.includes('id="agent-quick-confirm-popover"'));
  assert.equal(html.includes('class="ap-rule-dot"'), false, "no green rule dots");
  assert.equal(agentLaunchpadMarkup.includes("ap-rule-dot"), false, "no green rule dots");
  assert.equal(html.includes('class="ap-launchpad-dot'), false, "no launchpad header dots");
  assert.equal(agentLaunchpadMarkup.includes("ap-launchpad-dot"), false, "no launchpad header dots");
  assert.ok(html.includes('data-drawer-rest="tucked-ghosted"'));
  assert.ok(html.includes('data-drawer-shadow="hover-or-expanded-only"'));
  assert.ok(html.includes('class="drawer-seg-slider"'));
  assert.ok(html.includes('id="sidebar-resize-handle"'));
  // Left sidebar and right drawer width resize dividers share identical rgba(255, 255, 255, 0.14) triggered highlight color and 1px border thickness
  assert.ok(WORKBENCH_CSS.includes('border-right-color: rgba(255, 255, 255, 0.14);'));
  assert.ok(WORKBENCH_CSS.includes('border-left-color: rgba(255, 255, 255, 0.14);'));
  assert.equal(WORKBENCH_CSS.includes('rgba(245, 166, 35, 0.65)'), false, "left sidebar resize divider no longer uses legacy sacred gold");
  assert.equal(WORKBENCH_CSS.includes('.sidebar-resize-handle:hover::after'), false, "left sidebar resize divider uses 1px border without 2px pseudo-element overlay");
  // Left sidebar is an out-of-flow floating overlay (`position: absolute; left: 44px;`) that never squeezes canvas width
  assert.equal(WORKBENCH_CSS.includes("flex: 0 0 var(--sidebar-width"), false);
  assert.ok(WORKBENCH_CSS.includes(`--sidebar-width: ${SIDEBAR_DEFAULT_WIDTH}px;`),
    "The initial layout and sidebar reset use the same width");
  // Left sidebar uses `overflow-x: clip` to prevent horizontal scrolling or trackpad swipe shake from protruding resize handles
  assert.ok(WORKBENCH_CSS.includes("overflow-x: clip;"));
  assert.ok(WORKBENCH_CSS.includes(".ks-workspace[data-sidebar-state=\"pinned\"] .pane-tab-bar"));
  assert.ok(WORKBENCH_CSS.includes(".ks-workspace[data-sidebar-state=\"pinned\"] .aeon-scrubber-dock"));
  assert.ok(html.includes('id="canvas-help-btn"'));
  // Reset-view lives on the zoom readout itself: no separate icon button, no text button.
  assert.ok(html.includes('class="canvas-zoom-readout" id="canvas-zoom-label"'));
  assert.ok(html.includes('data-hud-action="reset-view"'));
  assert.ok(html.includes('data-i18n-title="canvas.resetView"'));
  assert.equal(html.includes('id="canvas-fit-btn"'), false, "the reset control is the zoom value");
  assert.equal(html.includes("canvas-hud-icon-btn"), false, "separate HUD icon button was removed");
  assert.ok(html.includes('id="canvas-help-popover"'));
  assert.ok(html.includes('data-timeline-layout="two-layer-bottom-dock"'));
  assert.ok(html.includes('data-bottom-dock-layout="two-layer-expandable"'));
  assert.ok(html.includes('data-dock-layer="1"'));
  assert.ok(html.includes('data-dock-layer="2"'));
  assert.ok(html.includes('id="bottom-dock-tabs"'));
  assert.ok(html.includes('id="bottom-dock-tab-timeline"'));
  assert.ok(html.includes('data-bottom-dock-tab="timeline"'));
  assert.equal(html.includes('id="bottom-dock-preview"'), false, "timeline layer 1 middle content is removed");
  assert.equal(html.includes('id="timeline-preview-steps"'), false, "timeline layer 1 middle steps are removed");
  assert.equal(html.includes('id="timeline-preview-nodes"'), false, "timeline layer 1 middle nodes are removed");
  assert.ok(html.includes('data-timeline-item-truncation="none"'));
  assert.ok(html.includes('data-timeline-item-max-lines="2"'));
  assert.ok(html.includes('data-temporal-transition="smooth-node-morph"'));
  assert.ok(html.includes('id="bottom-dock-summary"'));
  assert.ok(html.includes('data-bottom-dock-summary-for="timeline"'));
  assert.match(html, /<span id="time-scrubber-label" hidden>\s*<time id="time-scrubber-text"><\/time>\s*<button[^>]*id="timeline-return-live"/);
  const returnLiveButton = html.match(/<button[^>]*id="timeline-return-live"[^>]*>([\s\S]*?)<\/button>/)?.[1];
  assert.ok(returnLiveButton?.includes(Icons.chevronsRight));
  assert.doesNotMatch(html, /id="timeline-(?:active-summary|metrics-strip)"/);
  assert.ok(html.includes('id="bottom-dock-content-drawer"'));
  assert.ok(html.includes('id="bottom-dock-panel-timeline"'));
  assert.ok(html.includes('data-bottom-dock-panel="timeline"'));
  assert.ok(html.includes('data-dock-hover-expand="slide-up"'));
  assert.ok(html.includes('data-dock-leave-close="true"'));
  assert.ok(html.includes('data-dock-inside-click="keep-open-pin"'));
  assert.ok(html.includes('data-dock-outside-click="close"'));
  assert.ok(html.includes('id="agent-panel-view"'));
  assert.ok(html.includes('id="agent-context-bar"'));
  assert.ok(html.includes('id="agent-composer-input"'));
  assert.ok(html.includes('data-byok-ready="false"'));
  assert.ok(html.includes('id="agent-byok-hijack-view"'));
  assert.ok(html.includes('data-byok-hijack-view="dual-agent-launchpad"'));
  assert.ok(html.includes('data-react-island="agent-launchpad"'));
  for (const token of [
    'id="agent-launchpad-track-tabs"',
    'className="ap-launchpad-track-slider"',
    'data-launchpad-track="builtin"',
    'data-launchpad-track="mcp"',
    'id="agent-launchpad-builtin-card"',
    'id="agent-launchpad-mcp-card"',
    'id="agent-quick-enable-btn"',
    'id="agent-copy-onboard-prompt-btn"',
    'id="agent-hijack-open-byok-btn"',
    "MCP_CLIENT_SPECS.map",
  ]) {
    assert.ok(agentLaunchpadMarkup.includes(token), `AgentLaunchpadIsland.tsx missing ${token}`);
  }
  assert.deepEqual(
    MCP_CLIENT_SPECS.map((spec) => spec.kind),
    ["prompt", "cursor", "dsh", "opencode", "codex", "pi"],
  );
  assert.equal(agentLaunchpadMarkup.includes("ap-launchpad-grid"), false, "launchpad switches tracks via tabs instead of tiling side by side");
  assert.ok(!html.includes('id="agent-launchpad-builtin-card"'));
  assert.ok(!html.includes('id="agent-hijack-open-mcp-btn"'));
  assert.ok(!agentLaunchpadMarkup.includes('id="agent-hijack-open-mcp-btn"'));
  assert.ok(!html.includes("Windsurf") && !agentLaunchpadMarkup.includes("Windsurf"));
  assert.ok(html.includes('id="agent-model-switcher-popover"'));
  // PIT-02: Settings modal shell + all 4 panes live solely in SettingsDialog.tsx and its sub-islands.
  const settingsDialogMarkup = readFileSync(
    new URL("./workbench/ui/SettingsDialog.tsx", import.meta.url),
    "utf8",
  );
  const byokIslandMarkup = readFileSync(
    new URL("./workbench/ui/SettingsByokIsland.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(!html.includes('id="ks-settings-modal"'), "PIT-02: #ks-settings-modal lives only in SettingsDialog.tsx");
  assert.ok(!html.includes('id="byok-models-chip-list"'));
  assert.ok(!html.includes('id="byok-model-combobox"'));
  assert.ok(!html.includes('id="byok-catalog-model-select"'));
  assert.ok(!html.includes('id="settings-byok-apikey-input"'));
  const byokListSource = readFileSync(new URL("./workbench/ui/ByokModelList.tsx", import.meta.url), "utf8");
  assert.ok(byokIslandMarkup.includes("<ByokModelList"));
  for (const id of ["byok-model-list", "byok-model-search", "byok-browse-all"]) {
    assert.ok(!html.includes('id="' + id + '"'));
    assert.ok(byokListSource.includes('id="' + id + '"'));
  }
  assert.ok(!byokIslandMarkup.includes('id="byok-catalog-model-select"'));
  assert.ok(byokIslandMarkup.includes('id="settings-byok-apikey-input"'));
  assert.ok(settingsDialogMarkup.includes('id="ks-settings-modal"'));
  assert.ok(settingsDialogMarkup.includes('data-ui-library="shadcn-editorial-obsidian"'));
  assert.ok(settingsDialogMarkup.includes('data-zero-left-border-highlight="true"'));
  assert.ok(settingsDialogMarkup.includes('data-settings-size="large"'));
  assert.ok(settingsDialogMarkup.includes('data-byok-config="global-default-plus-project-override"'));
  assert.ok(settingsDialogMarkup.includes('data-byok-storage="direct-config-toml-multi-model"'));
  assert.ok(settingsDialogMarkup.includes('settings.tabWorkspace'));
  assert.ok(settingsDialogMarkup.includes('settings.tabMcp'));
  assert.ok(settingsDialogMarkup.includes('settings.tabByok'));
  assert.ok(settingsDialogMarkup.includes('settings.tabPlugins'));
  assert.ok(settingsDialogMarkup.includes('settings.tabAbout'));
  assert.ok(
    settingsDialogMarkup.indexOf('id: "workspace"') < settingsDialogMarkup.indexOf('id: "mcp"') &&
      settingsDialogMarkup.indexOf('id: "mcp"') < settingsDialogMarkup.indexOf('id: "byok"') &&
      settingsDialogMarkup.indexOf('id: "byok"') < settingsDialogMarkup.indexOf('id: "plugins"') &&
      settingsDialogMarkup.indexOf('id: "plugins"') < settingsDialogMarkup.indexOf('id: "about"'),
    "Settings tabs must be ordered: 通用 -> MCP -> 模型 -> 插件 -> 关于",
  );
  assert.ok(
    settingsDialogMarkup.indexOf('data-settings-pane="workspace"') <
      settingsDialogMarkup.indexOf('data-settings-pane="mcp"') &&
      settingsDialogMarkup.indexOf('data-settings-pane="mcp"') <
        settingsDialogMarkup.indexOf('data-settings-pane="byok"') &&
      settingsDialogMarkup.indexOf('data-settings-pane="byok"') <
        settingsDialogMarkup.indexOf('data-settings-pane="plugins"') &&
      settingsDialogMarkup.indexOf('data-settings-pane="plugins"') <
        settingsDialogMarkup.indexOf('data-settings-pane="about"'),
    "Settings panes must be ordered: workspace -> mcp -> byok -> plugins -> about",
  );
  assert.ok(settingsDialogMarkup.includes("data-active-settings-tab={activeTab}"));
  assert.ok(settingsDialogMarkup.includes("data-byok-scope-view={byokScopeTab}"));
  assert.ok(settingsDialogMarkup.includes('id="settings-byok-section"'));
  assert.ok(byokIslandMarkup.includes('data-byok-scope-tab="global"'));
  assert.ok(byokIslandMarkup.includes('data-byok-scope-tab="project"'));
  assert.ok(byokIslandMarkup.includes('data-byok-proj-policy="inherit"'));
  assert.ok(byokIslandMarkup.includes('data-byok-proj-policy="custom"'));
  assert.ok(byokIslandMarkup.includes('id="byok-project-inherited-card"'));
  assert.ok(byokIslandMarkup.includes('id="byok-endpoint-editor-card"'));
  assert.ok(byokIslandMarkup.includes('id="settings-byok-provider-select"'));
  assert.ok(byokIslandMarkup.includes('className="ks-byok-scope-slider"'));
  assert.ok(byokIslandMarkup.includes('<ByokSelect id="settings-byok-provider-select"'));
  assert.ok(byokIslandMarkup.includes('id="byok-edit-connection"'));
  assert.ok(byokIslandMarkup.includes('id="byok-confirm-selection"'));
  assert.equal(html.includes("ks-settings-diag"), false);
  // No left-edge highlight bars: markup never sets `border-left` inline, and the only thick
  // `border-left` rule in the stylesheet is the CodeMirror caret.
  assert.equal(/style="[^"]*border-left/.test(html), false);
  const thickLeftBorderSelectors = Array.from(
    WORKBENCH_CSS.matchAll(/([^{}]+)\{[^}]*border-left:\s*[2-9]px[^}]*\}/g),
    (m) => m[1].trim().replace(/\s+/g, " "),
  );
  assert.deepEqual(thickLeftBorderSelectors, [".cm-cursor, .cm-dropCursor"]);

});

test("canvas toolbar drops badges, then labels, until it fits beside the sidebar and drawer", async () => {
  const { CANVAS_TOOLBAR_DENSITIES, pickCanvasToolbarDensity } = await import(
    "./workbench/toolbar/canvasToolbarFit.ts"
  );
  assert.deepEqual(CANVAS_TOOLBAR_DENSITIES, ["full", "compact", "icons-right", "icons"]);

  // 1. The first density whose content fits wins; the tightest one stays when none fits
  const required = { full: 658, compact: 600, "icons-right": 330, icons: 220 } as const;
  const measure = (density: (typeof CANVAS_TOOLBAR_DENSITIES)[number]) => required[density];
  assert.equal(pickCanvasToolbarDensity(900, measure), "full");
  assert.equal(pickCanvasToolbarDensity(658, measure), "full");
  assert.equal(pickCanvasToolbarDensity(608, measure), "compact");
  assert.equal(pickCanvasToolbarDensity(448, measure), "icons-right");
  assert.equal(pickCanvasToolbarDensity(220, measure), "icons");
  assert.equal(pickCanvasToolbarDensity(128, measure), "icons");

  // 2. Markup hooks: the bar starts at full density, every trigger label can collapse, and
  //    #pane-tab-context sits between the groups for inline context pills in non-builtin views.
  const barHtml = INDEX_HTML.slice(
    INDEX_HTML.indexOf('<div class="pane-tab-bar"'),
    INDEX_HTML.indexOf("<!-- Floating Active Entity Filter HUD"),
  );
  assert.ok(barHtml.startsWith('<div class="pane-tab-bar" data-toolbar-density="full">'));
  for (const id of ["scope-toggle-label", "layout-trigger-label", "view-mode-trigger-label", "theme-trigger-label"]) {
    assert.ok(barHtml.includes(`class="ks-trigger-label" id="${id}"`), `${id} collapses`);
  }
  assert.ok(barHtml.includes('<div class="pane-tab-context" id="pane-tab-context"></div>'));
  assert.equal(INDEX_HTML.includes('id="toggle-project-overview-btn"'), false);
  assert.equal(INDEX_HTML.includes('id="project-overview-drawer"'), false);

  // 3. CSS: each density step hides its pieces; labels stay readable to screen readers
  assert.ok(WORKBENCH_CSS.includes('.pane-tab-bar[data-toolbar-density="icons"] .ks-trigger-label'));
  assert.equal(/\.ks-trigger-label\s*\{[^}]*display:\s*none/.test(WORKBENCH_CSS), false);
});

test("expanded drawer leaves the canvas room for its toolbar beside the pinned sidebar", async () => {
  const { CANVAS_MIN_VISIBLE_WIDTH, DRAWER_MAX_WIDTH, DRAWER_MIN_WIDTH, resolveCanvasDrawerMaxWidth } =
    await import("./workbench/drawer/drawerModel.ts");
  assert.equal(CANVAS_MIN_VISIBLE_WIDTH, 280);

  // 1. The cap is the tightest of the absolute max, 72% of the stage, and the room the canvas keeps
  assert.equal(resolveCanvasDrawerMaxWidth(2400, 0), DRAWER_MAX_WIDTH);
  assert.equal(resolveCanvasDrawerMaxWidth(1440, 248), 1440 - 248 - CANVAS_MIN_VISIBLE_WIDTH);
  assert.equal(resolveCanvasDrawerMaxWidth(1100, 0), Math.round(1100 * 0.72));
  assert.equal(resolveCanvasDrawerMaxWidth(960, 248), 432);
  assert.equal(resolveCanvasDrawerMaxWidth(960, 0), 680);
  // 2. It never drops below the drawer's own minimum, even when the canvas then gets less room
  assert.equal(resolveCanvasDrawerMaxWidth(960, 420), DRAWER_MIN_WIDTH);
  assert.equal(resolveCanvasDrawerMaxWidth(0, 0), DRAWER_MIN_WIDTH);

  // 3. The cap only shapes the shown width (`--drawer-w`): the dragged preference survives a pinned
  //    sidebar or a narrow window, and the resize handler re-syncs instead of re-committing it
  const metricsSrc = readFileSync(new URL("./workbench/drawer/drawerMetrics.ts", import.meta.url), "utf8");
  assert.ok(metricsSrc.includes("export function syncCanvasDrawerWidth()"));
  const sidebarSrc = readFileSync(new URL("./workbench/sidebar/leftSidebar.ts", import.meta.url), "utf8");
  assert.equal(sidebarSrc.match(/syncCanvasDrawerWidth\(\);/g)?.length, 2, "pin and width changes re-sync the drawer");
  const entrySrc = readFileSync(new URL("./browserEntry.ts", import.meta.url), "utf8");
  assert.equal(entrySrc.includes("applyCanvasDrawerWidth(wb.canvasDrawerWidth)"), false);
});

test("macOS top bar merges with the window title bar: overlay traffic lights, drag region and inset", async () => {
  const { resolveWindowChrome } = await import("./workbench/core/windowChrome.ts");

  // 1. Only a window whose host overlaid its title bar (macOS) insets the top bar; fullscreen hides the lights.
  //    The host says so itself (`window.__KS_WINDOW_CHROME__`), so the browser build and other platforms stay `system`
  assert.equal(resolveWindowChrome({ hostChrome: "mac-overlay", fullscreen: false }), "mac-overlay");
  assert.equal(resolveWindowChrome({ hostChrome: "mac-overlay", fullscreen: true }), "mac-fullscreen");
  assert.equal(resolveWindowChrome({ hostChrome: undefined, fullscreen: false }), "system");
  assert.equal(resolveWindowChrome({ hostChrome: "something-else", fullscreen: false }), "system");

  // 2. The top bar is a deep drag region (buttons and selects keep their clicks) and starts as system chrome
  assert.ok(INDEX_HTML.includes('<html lang="zh-CN" data-theme="cosmos" class="dark" data-window-chrome="system">'));
  assert.ok(INDEX_HTML.includes('<header class="ks-topbar" data-topbar-layout="in-flow-grid-centered" data-tauri-drag-region="deep">'));

  // 3. The left track clears the traffic lights (green button ends at x 78px) with an 18px gap before the
  //    wordmark (12px bar padding + 84px); the grid stays centered on the window
  assert.match(WORKBENCH_CSS, /\[data-window-chrome="mac-overlay"\] \.topbar-left \{[^}]*padding-left: 84px;/);

  // 4. Host: overlay title bar with hidden title and centered lights on macOS; drag needs two window permissions
  const shellRs = readFileSync(new URL("../src-tauri/src/desktop_shell.rs", import.meta.url), "utf8");
  assert.ok(shellRs.includes(".title_bar_style(TitleBarStyle::Overlay)"));
  assert.ok(shellRs.includes(".hidden_title(true)"));
  assert.ok(shellRs.includes(".traffic_light_position(LogicalPosition::new("));
  // Lights centered in the 44px bar: on macOS 26+ the 14px buttons sit at `y - 9`, so y 24 puts them at 15–29px
  assert.ok(shellRs.includes("const TRAFFIC_LIGHT_POSITION: (f64, f64) = (18.0, 24.0);"));
  assert.ok(shellRs.includes(".initialization_script(WINDOW_CHROME_INIT_JS)"));
  assert.ok(shellRs.includes(`window.__KS_WINDOW_CHROME__ = 'mac-overlay';`));
  const capability = JSON.parse(
    readFileSync(new URL("../src-tauri/capabilities/main-window.json", import.meta.url), "utf8"),
  ) as { permissions: string[] };
  assert.deepEqual(capability.permissions, [
    "allow-dispatch-ipc",
    "allow-ack-window-release",
    "allow-snapshot-revisions",
    "allow-pick-project-directory",
    "allow-embedding-model",
    "allow-reveal-in-file-manager",
    "allow-list-open-targets",
    "allow-open-project-with-target",
    "allow-byok-proxy-stream",
    "allow-byok-proxy-cancel",
    "allow-agent-session-list",
    "allow-agent-session-load",
    "allow-agent-session-save",
    "allow-agent-session-delete",
    "allow-plugin-state-load",
    "allow-plugin-state-save",
    "allow-plugin-state-merge-source-index-consent",
    "allow-byok-list-models",
    "allow-byok-test-connection",
    "allow-byok-catalog-models",
    "allow-byok-effort-catalog",
    "allow-probe-agent-environment",
    "allow-app-update-check",
    "allow-app-update-install",
    "allow-app-restart",
    "allow-set-app-zoom",
    "core:event:allow-listen",
    "core:window:allow-start-dragging",
    "core:window:allow-internal-toggle-maximize",
  ]);
});

test("KeystavePiAgentRuntime executes @earendil-works/pi-agent-core TypeBox tools and forks session branches", async () => {
  let activeBranch = "main";
  const upsertedLines: string[] = [];

  const runtime = new KeystavePiAgentRuntime({
    getVaultContext: () => ({
      project_id: "2025-risk-audit",
      project_name: "2025 商业尽调与风控复盘",
      project_mode: "decision_os",
      active_file_path: "cases/2025-w-partnership.md",
      active_branch_id: activeBranch,
      what_if_generations: { "what-if/escrow-milestone-audit": "gen-1" },
      scrubber_timestamp: null,
      highlighted_entity: "W女士",
      focused_node_id: "d-401",
      pinned_node_ids: [],
      nodes: [
        {
          node_id: "#f-101",
          branch_id: "main",
          case_id: "2025-w-partnership",
          rank: 1,
          kind: "fact",
          class: "evidence",
          status: "active",
          event_time: "2026-06-17",
          recorded_at: "2026-06-17",
          invalidated_at: null,
          content: "与 @W女士 签署合作意向书",
          entities: ["W女士"],
          line_number: 12,
        },
        {
          node_id: "#n-201",
          branch_id: "main",
          case_id: "2025-w-partnership",
          rank: 2,
          kind: "note",
          class: "claim",
          status: "falsified",
          event_time: "2026-06-18",
          recorded_at: "2026-06-18",
          invalidated_at: "2026-06-26",
          content: "假设 @W女士 持有独家渠道资质",
          entities: ["W女士"],
          line_number: 18,
        },
        {
          node_id: "#d-401",
          branch_id: "main",
          case_id: "2025-w-partnership",
          rank: 4,
          kind: "decision",
          class: "decision",
          status: "stale",
          event_time: "2026-06-19",
          recorded_at: "2026-06-19",
          invalidated_at: null,
          content: "决定向 @W女士 释放首期预付款",
          entities: ["W女士"],
          line_number: 24,
        },
        {
          node_id: "#prin-001",
          branch_id: "main",
          case_id: "core-principles",
          tier: "principle",
          rank: 6,
          kind: "principle",
          class: "principle",
          status: "active",
          event_time: null,
          recorded_at: "2026-06-30",
          invalidated_at: null,
          content: "核心资质原件穿透核验原则",
          entities: [],
          line_number: 8,
        },
      ],
      edges: [
        {
          source_id: "#n-201",
          target_id: "#d-401",
          branch_id: "main",
          polarity: "positive",
          relation: "supports",
        },
      ],
    }),
    executeUpsert: async () => assert.fail("Sandbox steps must not reach the mainline capture tool."),
    upsertWhatIfNodes: async ({ branch_id, generation_id, nodes }) => {
      assert.equal(branch_id, activeBranch);
      assert.equal(generation_id, "gen-1");
      upsertedLines.push(...nodes.map((node) => node.content));
      return {
        upserted_node_ids: ["d-409"],
        file_path: `${branch_id}.md`,
        mutation_id: "mut-pi-001",
      };
    },
  });

  // 1. Diagnose stale & falsification chain (`/诊断`) -> runs `keystave_recall` + `keystave_invalidate`
  const diagTurn = await runtime.runPrompt("/诊断", { lang: "zh", intentOverride: "ask" });
  assert.equal(diagTurn.traces.length, 2);
  assert.equal(diagTurn.traces[0].tool, "keystave_recall");
  assert.equal(diagTurn.traces[1].tool, "keystave_invalidate");
  assert.ok(diagTurn.assistantMarkdown.includes("<code>#n-201</code>"));
  assert.ok(diagTurn.assistantMarkdown.includes("<code>#d-401</code>"));
  assert.ok(diagTurn.thinkingText?.includes("双时态图谱检索"));

  // 2. Propose counterfactual What-If branch (`/推演`) -> runs `keystave_recall` + `keystave_branch_what_if`
  const whatIfTurn = await runtime.runPrompt("/推演", { lang: "zh", intentOverride: "ask" });
  assert.ok(whatIfTurn.traces.some((tr) => tr.tool === "keystave_branch_what_if"));
  assert.ok(whatIfTurn.toolDetails.some((d) => d.details?.kind === "what_if_proposal"));
  assert.ok(!whatIfTurn.assistantMarkdown.includes("<code>pi</code>"));

  // 3. Fork session to `what-if/escrow-milestone-audit` and weave a new node (`/织入`)
  activeBranch = "what-if/escrow-milestone-audit";
  const branchInfo = runtime.syncSessionBranch("2025-risk-audit", activeBranch);
  assert.equal(branchInfo.sessionKey, "2025-risk-audit::what-if/escrow-milestone-audit::default");
  assert.equal(branchInfo.conversationId, "default");
  assert.equal(branchInfo.forkedFromMain, true);

  const weaveTurn = await runtime.runPrompt("2026-06-29 决定与 @W女士 启动共管账户止损交割", {
    lang: "zh",
    intentOverride: "weave",
  });
  assert.equal(upsertedLines.length, 1);
  assert.equal(weaveTurn.traces[0].tool, "keystave_upsert");
  assert.ok(weaveTurn.assistantMarkdown.includes("<code>#d-409</code>"));
  assert.ok(!weaveTurn.assistantMarkdown.includes("pi-agent-core"));

  // 4. Verify BYOK endpoint switching (global vs project override) & pi-web-ui component rendering
  runtime.setEndpointConfig({
    provider: "openai",
    modelId: "gpt-4o-mini",
    baseUrl: "https://api.openai.com/v1",
    apiKeyEnv: "OPENAI_API_KEY",
    scope: "project",
  });
  assert.equal(runtime.getEndpointConfig().provider, "openai");
  assert.equal(runtime.getEndpointConfig().scope, "project");

  const { renderPiThinkingBlockHtml, renderPiToolTraceBlockHtml } = await import("./index.ts");
  const esc = (s: string) => s;
  const thinkingHtml = renderPiThinkingBlockHtml(diagTurn.thinkingText, "zh", esc);
  assert.ok(thinkingHtml.includes("<pi-thinking-block"));
  assert.ok(thinkingHtml.includes("思考过程"));
  assert.ok(!thinkingHtml.includes("双时态因果推理链"));
  const activeThinkingHtml = renderPiThinkingBlockHtml(diagTurn.thinkingText, "zh", esc, {
    thinkingActive: true,
  });
  assert.ok(activeThinkingHtml.includes("思考中…"));
  assert.ok(activeThinkingHtml.includes('data-thinking-active="true"'));
  const enThinkingHtml = renderPiThinkingBlockHtml(diagTurn.thinkingText, "en", esc);
  assert.ok(enThinkingHtml.includes("Thinking"));
  assert.ok(!enThinkingHtml.includes("Bi-Temporal Causal Reasoning"));
  const enActiveThinkingHtml = renderPiThinkingBlockHtml(diagTurn.thinkingText, "en", esc, {
    thinkingActive: true,
  });
  assert.ok(enActiveThinkingHtml.includes("Thinking…"));
  const traceHtml = renderPiToolTraceBlockHtml(
    {
      traces: diagTurn.traces,
      traceSummary: "召回 4 个节点",
      traceMs: diagTurn.totalDurationMs,
      providerUsed: diagTurn.providerUsed,
      modelUsed: diagTurn.modelUsed,
    },
    esc,
  );
  assert.ok(traceHtml.includes("<pi-tool-message"));
  assert.ok(traceHtml.includes('class="ap-trace-chevron"'));
  assert.ok(traceHtml.includes('<ul class="ap-trace-body">'));
  assert.ok(traceHtml.includes('<li class="ap-trace-row">'));
  assert.ok(traceHtml.includes('<code class="ap-trace-tool"'));
  assert.ok(!traceHtml.includes("embedded-pi"));
  assert.ok(!traceHtml.includes("pi-bitemporal-local"));
  assert.ok(!traceHtml.includes("pi-provider-trace-tag"));

  const streamingTraceHtml = renderPiToolTraceBlockHtml(
    {
      traces: diagTurn.traces,
    },
    esc,
  );
  assert.ok(streamingTraceHtml.includes("keystave_recall → keystave_invalidate"));
  assert.ok(!streamingTraceHtml.includes("embedded-pi"));
  assert.ok(!streamingTraceHtml.includes("pi-bitemporal-local"));
  assert.ok(!streamingTraceHtml.includes("pi-provider-trace-tag"));
  assert.ok(!streamingTraceHtml.includes("ap-trace-ms"));
  assert.ok(!streamingTraceHtml.includes("1ms"));

  const realByokTraceHtml = renderPiToolTraceBlockHtml(
    {
      traces: diagTurn.traces,
      traceSummary: "召回 4 个节点",
      traceMs: 420,
      providerUsed: "openai",
      modelUsed: "gpt-4o-mini",
    },
    esc,
  );
  assert.ok(realByokTraceHtml.includes("openai / gpt-4o-mini"));
  assert.ok(realByokTraceHtml.includes("420ms"));

  const modelOnlyTraceHtml = renderPiToolTraceBlockHtml(
    {
      traces: diagTurn.traces,
      providerUsed: "embedded-pi",
      modelUsed: "qwen2.5:14b",
    },
    esc,
  );
  assert.ok(modelOnlyTraceHtml.includes('<span class="pi-provider-trace-tag">qwen2.5:14b</span>'));
  assert.ok(!modelOnlyTraceHtml.includes("embedded-pi"));
  assert.ok(!modelOnlyTraceHtml.includes(" / "));

  assert.match(WORKBENCH_CSS, /\.ap-trace-tools\s*\{[^}]*flex:\s*0 1 auto;/);
  assert.match(WORKBENCH_CSS, /ul\.ap-trace-body\s*\{[^}]*list-style:\s*none;/);
  assert.match(WORKBENCH_CSS, /\.ap-trace-row\s*\{[^}]*display:\s*grid;/);
  assert.match(WORKBENCH_CSS, /\.ap-send-btn\.is-stop\s*\{[^}]*border:\s*1px solid/);
  assert.match(WORKBENCH_CSS, /\.ap-body \.ap-stopped\s*\{/);
});

test("KeystaveCameraRig3D (Plan B 4x4 Mat4) performs perspective foreshortening, 360° yaw orbit, and round-trip ground unprojection", async () => {
  const {
    KeystaveCameraRig3D,
    buildRoundedRectPerimeter3D,
  } = await import("./index.ts");
  const {
    getSandboxGroundBasis,
    unprojectSandboxScreenDeltaToGround,
  } = await import("./browserEntry.ts");

  const W = 800;
  const H = 440;
  const pitch = 0.72;

  // 1. Orthonormal basis preserves area determinant `ux * vy - vx * uy === pitch` across full 360° yaw orbit
  for (const yaw of [-Math.PI, -1.2, -0.45, -0.14, 0, 0.35, Math.PI * 0.5, Math.PI]) {
    const basis = getSandboxGroundBasis(yaw, pitch);
    const det = basis.ux * basis.vy - basis.vx * basis.uy;
    assert.ok(Math.abs(det - pitch) < 1e-6, `Expected det=${pitch} at yaw=${yaw}, got ${det}`);

    const orthoRig = new KeystaveCameraRig3D({
      yaw,
      pitch,
      lookAtX: 620,
      lookAtY: 320,
      orthoBlend: 1.0,
    });
    assert.equal(orthoRig.viewProjMatrix.length, 16);

    const pOrigin = orthoRig.projectPoint(620, 320, 0);
    const pTarget = orthoRig.projectPoint(620 + 240, 320 - 150, 0);
    const unproj = unprojectSandboxScreenDeltaToGround(
      pTarget.x - pOrigin.x,
      pTarget.y - pOrigin.y,
      yaw,
      pitch,
    );
    assert.ok(Math.abs(unproj.dWx - 240) < 1e-6);
    assert.ok(Math.abs(unproj.dWy - -150) < 1e-6);
  }

  // 2. Perspective-blended CameraRig (`orthoBlend: 0.42`) makes the far edge shorter than the near edge
  //    (eliminating the orthographic parallel-line reverse-perspective optical illusion)
  const perspRig = new KeystaveCameraRig3D({
    yaw: 0,
    pitch,
    lookAtX: 620,
    lookAtY: 320,
    orthoBlend: 0.42,
  });
  const farNW = perspRig.projectPoint(620 - W * 0.5, 320 - H * 0.5, 0);
  const farNE = perspRig.projectPoint(620 + W * 0.5, 320 - H * 0.5, 0);
  const nearSW = perspRig.projectPoint(620 - W * 0.5, 320 + H * 0.5, 0);
  const nearSE = perspRig.projectPoint(620 + W * 0.5, 320 + H * 0.5, 0);

  const farEdgeWidth = Math.hypot(farNE.x - farNW.x, farNE.y - farNW.y);
  const nearEdgeWidth = Math.hypot(nearSE.x - nearSW.x, nearSE.y - nearSW.y);
  assert.ok(
    farEdgeWidth < nearEdgeWidth,
    `Expected far edge (${farEdgeWidth}) < near edge (${nearEdgeWidth}) under perspective division`,
  );
  assert.ok(farNW.depth > nearSW.depth, "Far North vertices must have greater camera depth than near South vertices");

  // 3. 3D Rounded Rectangle perimeter generator produces closed ring with unit outward normals
  const perim = buildRoundedRectPerimeter3D(100, 100, 500, 360, 16, 6);
  assert.equal(perim.length, 4 * 7);
  for (const pt of perim) {
    assert.ok(Math.abs(Math.hypot(pt.nx, pt.ny) - 1.0) < 1e-6);
  }

  // 4. Theme-differentiated 3D architectural mesh primitives execute backface culling & projection
  const {
    draw3DCylinderMesh,
    draw3DFrustumMesh,
    draw3DOctahedronMesh,
    draw3DOrbitalRing,
    draw3DWireframeBox,
  } = await import("./index.ts");
  let fillCalls = 0;
  let strokeCalls = 0;
  let arcCalls = 0;
  const mockCtx = {
    lineWidth: 1,
    strokeStyle: "",
    fillStyle: "",
    save() {},
    restore() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    fill() {
      fillCalls++;
    },
    stroke() {
      strokeCalls++;
    },
    arc() {
      arcCalls++;
    },
  } as unknown as CanvasRenderingContext2D;

  draw3DFrustumMesh(mockCtx, perspRig, 620, 320, 0, 24, 24, 18, 18, 14, "#6366F1", "#4F46E5", "#3730A3", "#A5B4FC", 0.25);
  draw3DCylinderMesh(mockCtx, perspRig, 620, 320, 14, 12, 8, 22, 6, "#34D399", "#10B981", "#6EE7B7", 0.4);
  draw3DOctahedronMesh(mockCtx, perspRig, 620, 320, 42, 10, 14, "#FDE68A", "#D97706", "#FBBF24", 1.1);
  draw3DOrbitalRing(mockCtx, perspRig, 620, 320, 30, 22, 0.35, -0.22, 0.8, "#38BDF8", 1.2, 2, "#FAF9F5", 20);
  draw3DWireframeBox(mockCtx, perspRig, 620, 320, 0, 22, 22, 36, "#38BDF8", 0.55, "#7DD3FC");

  assert.ok(fillCalls >= 14, `Expected >= 14 3D mesh facet fills, got ${fillCalls}`);
  assert.ok(strokeCalls >= 16, `Expected >= 16 3D mesh strokes, got ${strokeCalls}`);
  assert.equal(arcCalls, 2, "Expected 2 orbiting satellite beads on draw3DOrbitalRing");

  // 5. Canvas2D fallback meshes: every family draws the shared layer forms (`resolveNodeMeshForStatus`)
  const {
    NODE_FORM_ARCHETYPES,
    renderPrebuilt3DMesh,
    resolveMeshMaterialPalette,
    resolveNodeMeshForStatus,
  } = await import("./index.ts");

  for (const family of ["plaster", "frosted", "boardgame", "contour"] as const) {
    for (const archId of NODE_FORM_ARCHETYPES) {
      for (const status of ["active", "falsified"]) {
        const asset = resolveNodeMeshForStatus(family, archId, status);
        const themeAccent = { accentHex: "#2DBED7", coreHex: "#7DD3FC" };
        const palette = resolveMeshMaterialPalette(family, themeAccent, status, "main", false);
        const res = renderPrebuilt3DMesh(mockCtx, perspRig, asset, palette, 620, 320, 0, 1.2, 0.5, 1.0);
        assert.ok(
          res.renderedFaceCount >= 4,
          `Expected >= 4 visible facets for ${archId} (${family}, ${status}), got ${res.renderedFaceCount}`,
        );
      }
    }
  }
});

test("Critically-damped log-zoom spring provides smooth S-curve damping and zero cursor-anchor drift", async () => {
  const { applyWheelZoomImpulse, stepCriticallyDampedZoomSpring } = await import("./index.ts");

  const state = {
    zoom: 0.92,
    targetZoom: 0.92,
    logZoomVelocity: 0,
    panX: 54,
    panY: 38,
    targetPanX: 54,
    targetPanY: 38,
    panVelX: 0,
    panVelY: 0,
    anchorScreenX: 420,
    anchorScreenY: 260,
  };

  // World coordinate under cursor `(420, 260)` before zooming
  const initialWorldX = (state.anchorScreenX - state.panX) / state.zoom;
  const initialWorldY = (state.anchorScreenY - state.panY) / state.zoom;

  // 1. Trackpad micro-delta (-1.5px) produces a gentle <0.5% impulse (not an abrupt 8% jump)
  applyWheelZoomImpulse(state, -1.5, 0, 420, 260, false);
  assert.ok(state.targetZoom > 0.92 && state.targetZoom < 0.926);

  // 2. Wheel zoom-in impulse (-48px)
  applyWheelZoomImpulse(state, -48, 0, 420, 260, false);
  const targetAfterWheel = state.targetZoom;
  assert.ok(targetAfterWheel > 1.0);

  // 3. Step 60 frames at 120Hz (dt = 1/120s): verify zero overshoot & zero cursor-anchor drift!
  let prevZoom = state.zoom;
  for (let frame = 0; frame < 60; frame++) {
    stepCriticallyDampedZoomSpring(state, 1 / 120);
    assert.ok(state.zoom >= prevZoom - 1e-9, "Zoom must increase monotonically without oscillation");
    assert.ok(state.zoom <= targetAfterWheel + 1e-9, "Critically-damped spring must never overshoot targetZoom");

    const curWorldX = (state.anchorScreenX - state.panX) / state.zoom;
    const curWorldY = (state.anchorScreenY - state.panY) / state.zoom;
    assert.ok(
      Math.abs(curWorldX - initialWorldX) < 1e-9 && Math.abs(curWorldY - initialWorldY) < 1e-9,
      `Cursor focal point drifted during zoom frame ${frame}: (${curWorldX}, ${curWorldY}) vs (${initialWorldX}, ${initialWorldY})`,
    );
    prevZoom = state.zoom;
  }

  assert.ok(Math.abs(state.zoom - targetAfterWheel) < 1e-3);
});

test("Ordinary wheel zoom reaches the 1% floor without undershooting it", async () => {
  const { applyWheelZoomImpulse, stepCriticallyDampedZoomSpring, ZOOM_MIN, ZOOM_MAX } = await import(
    "./index.ts"
  );

  assert.equal(ZOOM_MIN, 0.01);
  assert.equal(ZOOM_MAX, 2.1);

  const state = {
    zoom: 0.92,
    targetZoom: 0.92,
    logZoomVelocity: 0,
    panX: 54,
    panY: 38,
    targetPanX: 54,
    targetPanY: 38,
    panVelX: 0,
    panVelY: 0,
    anchorScreenX: 420,
    anchorScreenY: 260,
  };

  // 1. Hammer the wheel-out impulse far past the floor: target clamps exactly at `ZOOM_MIN`
  let framesToFloor = 0;
  for (let i = 0; i < 200; i++) {
    applyWheelZoomImpulse(state, 240, 0, 420, 260, false);
    framesToFloor++;
    assert.ok(
      state.targetZoom >= ZOOM_MIN - 1e-12,
      `targetZoom ${state.targetZoom} dropped below the 1% floor`,
    );
    if (Math.abs(state.targetZoom - ZOOM_MIN) < 1e-9) break;
  }
  assert.ok(framesToFloor > 4, "reaching the floor should take several wheel notches, not one jump");
  assert.ok(Math.abs(state.targetZoom - ZOOM_MIN) < 1e-9);

  // 2. The spring settles exactly on the floor without undershooting it
  let prevZoom = state.zoom;
  for (let frame = 0; frame < 900; frame++) {
    stepCriticallyDampedZoomSpring(state, 1 / 120);
    assert.ok(
      state.zoom >= ZOOM_MIN - 1e-9,
      `spring undershot the 1% floor: ${state.zoom}`,
    );
    assert.ok(
      state.zoom <= prevZoom + 1e-9,
      "spring must decrease monotonically towards the floor (no oscillation)",
    );
    prevZoom = state.zoom;
  }
  assert.ok(Math.abs(state.zoom - ZOOM_MIN) < 1e-12, `expected 1% overview, got ${state.zoom}`);

  // 3. From the floor the wheel can climb back up again
  applyWheelZoomImpulse(state, -240, 0, 420, 260, false);
  assert.ok(state.targetZoom > ZOOM_MIN, "zoom-in must work again from the floor");
  for (let frame = 0; frame < 240; frame++) {
    stepCriticallyDampedZoomSpring(state, 1 / 120);
  }
  assert.ok(Math.abs(state.zoom - state.targetZoom) < 1e-3);
});

test("Sub-percent wheel zoom keeps the cursor fixed and restores the settled camera from storage", async () => {
  const {
    applyPersistedCanvasViewportState, applyWheelZoomImpulse, formatCanvasZoom,
    getCurrentSettledCanvasViewportState, loadCanvasViewportStateFromStorage,
    saveCanvasViewportStateToStorage, stepCriticallyDampedZoomSpring,
  } = await import("./index.ts");
  assert.equal(formatCanvasZoom(0.925), "93%");
  assert.equal(formatCanvasZoom(0.0157), "1.6%");
  assert.equal(formatCanvasZoom(0.000037654), "0.0038%");
  assert.equal(formatCanvasZoom(1e-6), "0.0001%");

  const before = getCurrentSettledCanvasViewportState();
  const oldPivot = wb.zoomPivotAroundCursor;
  const oldProject = wb.lastRestoredViewportProjectId;
  const host = globalThis as Record<string, unknown>;
  const previousWindow = host.window;
  const project = "camera-deep-zoom";
  const storage = new Map<string, string>();
  host.window = { localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  } };
  try {
    const state = {
      zoom: 0.000037654, targetZoom: 0.000037654, logZoomVelocity: 0,
      panX: -217, targetPanX: -217, panY: 62, targetPanY: 62,
      panVelX: 0, panVelY: 0, anchorScreenX: 521, anchorScreenY: 377,
    };
    const wx = (state.anchorScreenX - state.panX) / state.zoom;
    const wy = (state.anchorScreenY - state.panY) / state.zoom;
    // After a resize, the restored view may already be below the new wheel floor.
    applyWheelZoomImpulse(state, -2, 0, state.anchorScreenX, state.anchorScreenY, true);
    assert.ok(state.targetZoom > state.zoom && state.targetZoom - state.zoom < 1e-6);
    applyPersistedCanvasViewportState({ zoom: state.zoom, panX: state.panX, panY: state.panY });
    wb.targetZoom = state.targetZoom;
    wb.zoomAnchorScreenX = state.anchorScreenX;
    wb.zoomAnchorScreenY = state.anchorScreenY;
    wb.zoomPivotAroundCursor = true;
    // Saving before the spring settles must include the remaining pivot correction.
    saveCanvasViewportStateToStorage(project);
    wb.persistedProjectViewportMap.delete(project);
    applyPersistedCanvasViewportState({ zoom: 1, panX: 0, panY: 0 });
    const restored = loadCanvasViewportStateFromStorage(project);
    assert.ok(restored);
    assert.equal(restored.zoom, state.targetZoom);
    assert.equal(wb.zoom, state.targetZoom);
    assert.ok(Math.abs(wx * wb.zoom + wb.panX - state.anchorScreenX) < 0.01);
    assert.ok(Math.abs(wy * wb.zoom + wb.panY - state.anchorScreenY) < 0.01);
    for (let frame = 0; frame < 240; frame++) {
      const previous = state.zoom;
      stepCriticallyDampedZoomSpring(state, 1 / 120);
      if (frame === 0) assert.ok(state.zoom > previous && state.zoom < state.targetZoom);
      assert.ok(state.zoom >= previous && state.zoom <= state.targetZoom);
      assert.ok(Math.abs(wx * state.zoom + state.panX - state.anchorScreenX) < 1e-8);
      assert.ok(Math.abs(wy * state.zoom + state.panY - state.anchorScreenY) < 1e-8);
    }
    assert.equal(state.zoom, state.targetZoom);
  } finally {
    if (previousWindow === undefined) delete host.window;
    else host.window = previousWindow;
    wb.persistedProjectViewportMap.delete(project);
    wb.lastRestoredViewportProjectId = oldProject;
    applyPersistedCanvasViewportState(before);
    wb.zoomPivotAroundCursor = oldPivot;
  }
});

test("A long fit keeps a distant world point between its two screen positions throughout the flight", async () => {
  const { stepCriticallyDampedZoomSpring } = await import("./index.ts");
  const nearlyEqual = {
    zoom: 0.01, targetZoom: 0.01 + 1e-12, logZoomVelocity: 0,
    panX: 0, panY: 0, targetPanX: 1200, targetPanY: 0,
    panVelX: 0, panVelY: 0, anchorScreenX: 0, anchorScreenY: 0, pivotAroundAnchor: false,
  };
  stepCriticallyDampedZoomSpring(nearlyEqual, 1 / 60);
  assert.ok(nearlyEqual.panX > 0 && nearlyEqual.panX < nearlyEqual.targetPanX);
  const wx = 1_200_000;
  const wy = -410_000;
  for (const [from, to] of [[0.00045, 0.92], [0.92, 0.00045]]) {
    const state = {
      zoom: from, targetZoom: to, logZoomVelocity: 0,
      panX: 100 - wx * from, panY: 400 - wy * from,
      targetPanX: 600 - wx * to, targetPanY: 200 - wy * to,
      panVelX: 0, panVelY: 0, anchorScreenX: 0, anchorScreenY: 0, pivotAroundAnchor: false,
    };
    for (let frame = 0; frame < 240; frame++) {
      stepCriticallyDampedZoomSpring(state, 1 / 60);
      const x = wx * state.zoom + state.panX;
      const y = wy * state.zoom + state.panY;
      assert.ok(x >= 99.999 && x <= 600.001 && y >= 199.999 && y <= 400.001);
    }
    assert.equal(state.zoom, to);
    assert.ok(Math.abs(state.panX - state.targetPanX) < 1e-6);
  }
});

test("Fit and the zoom percentage preserve the chosen orbit in all spaces and layouts", async () => {
  const {
    applyPersistedCanvasViewportState, computeFitCameraTargetForBounds, computeSceneTargetWorldBounds,
    getCurrentSettledCanvasViewportState, resetCameraViewAndFit, setHeadlessTestSnapshot,
  } = await import("./index.ts");
  const { SEMANTIC_LAYOUT_ALGORITHMS } = await import("./workbench/core/types.ts");
  const { getCustomNodePosKey } = await import("./workbench/canvas/customPositions.ts");
  const { resolveCanvasWheelMinZoom } = await import("./workbench/canvas/sceneBounds.ts");
  const { computeVisibleWorldRect2D, computeVisibleCanvasRect3D } = await import("./workbench/canvas/viewCulling.ts");
  const { wireCanvasWheel } = await import("./workbench/canvas/interaction/canvasWheel.ts");
  const { releaseHoverPeekGestureSuppression } = await import("./workbench/canvas/detailCard/nodeDetailStore.ts");
  const { wireCanvasControls } = await import("./workbench/toolbar/toolbarControls.ts");
  const before = getCurrentSettledCanvasViewportState();
  const previousSnapshot = wb.SNAP;
  const project = "camera-fit-regression";
  const files = Array.from({ length: 128 }, (_, i) => ({
    id: `doc${i}`, rel_path: `cases/doc${i}.md`, kind: "case", title: `Document ${i}`,
  }));
  const nodes = Array.from({ length: 1024 }, (_, i) => ({
    node_id: `#n${i}`, case_id: files[i % files.length].id, tier: "case", branch_id: "main",
    kind: "fact", status: "active", rank: i % 4, content: "node", line_number: i,
    event_time: "2026-07-01", recorded_at: "2026-07-01",
  }));
  let nodeReads = 0;
  Object.defineProperty(nodes[0], "node_id", { get() { nodeReads++; return "#n0"; } });
  const host = globalThis as Record<string, unknown>;
  const previousDocument = host.document;
  const readout = { onclick: null as ((ev: MouseEvent) => void) | null, textContent: "" };
  let wheel!: (ev: WheelEvent) => void;
  const canvas = {
    hasAttribute: () => false,
    getBoundingClientRect: () => ({ left: 20, top: 40, right: 900, bottom: 760, width: 880, height: 720 }),
    addEventListener: (event: string, fn: typeof wheel) => { if (event === "wheel") wheel = fn; },
  } as unknown as HTMLCanvasElement;
  host.document = {
    getElementById: (id: string) => id === "canvas-zoom-label" ? readout : id === "bitemporal-graph-canvas" ? canvas : null,
    querySelectorAll: () => [],
  };
  try {
    wireCanvasControls();
    wireCanvasWheel(canvas);
    assert.ok(readout.onclick);
    setHeadlessTestSnapshot({
      active_project_id: project, active_branch_id: "main", vault_files: files,
      scene: { nodes, edges: [] }, scrubber_timestamp: null, active_file_path: files[0].rel_path,
    } as unknown as Parameters<typeof setHeadlessTestSnapshot>[0], {
      sidebarExpanded: true, sidebarWidth: 248, drawerExpanded: false, bottomDockOpen: true,
    });
    for (const viewPreset of ["2d_workflow", "3d_low", "3d_space_horizon"] as const) {
      const viewMode = viewPreset === "2d_workflow" ? "2d" : "3d";
      for (const layoutAlgo of SEMANTIC_LAYOUT_ALGORITHMS) {
        const scenario = `${viewPreset} / ${layoutAlgo}`;
        applyPersistedCanvasViewportState({
          viewMode, viewPreset, layoutAlgo, canvasScope: "project",
          cameraYaw: 0.29, cameraPitch: 0.52, zoom: 0.75, panX: 30, panY: 40,
        });
        // The orbit is still settling. Fit must project at the target pose.
        wb.targetCameraYaw = 0.67;
        wb.targetCameraPitch = 0.63;
        const key = getCustomNodePosKey("n0", "main", viewMode);
        // Force both horizontal (sidebar) and vertical (dock) constraints across the cases.
        wb.customNodePosMap.set(key, layoutAlgo === "chronological"
          ? { wx: 80_000, wy: -1_100_000, wz: 230_000 }
          : { wx: 1_200_000, wy: -410_000, wz: 230_000 });
        const coldFloor = resolveCanvasWheelMinZoom(880, 720);
        const bounds = computeSceneTargetWorldBounds();
        const expected = computeFitCameraTargetForBounds(bounds, 880, 720, {
          leftSidebarInset: 248, bottomDockInset: 68,
        });
        assert.ok(expected.targetZoom > 0 && expected.targetZoom < 0.01, scenario);
        assert.ok(bounds.minX * expected.targetZoom + expected.targetPanX >= 248 + 35, scenario);
        assert.ok(bounds.maxX * expected.targetZoom + expected.targetPanX <= 880 - 35, scenario);
        assert.ok(bounds.minY * expected.targetZoom + expected.targetPanY >= 35, scenario);
        assert.ok(bounds.maxY * expected.targetZoom + expected.targetPanY <= 720 - 68 - 35, scenario);
        const cullRect = viewMode === "2d" ? computeVisibleWorldRect2D : computeVisibleCanvasRect3D;
        const visible = cullRect(880, 720, expected.targetPanX, expected.targetPanY, expected.targetZoom, 0);
        assert.ok(visible.minX < bounds.minX && visible.maxX > bounds.maxX, scenario);
        assert.ok(visible.minY < bounds.minY && visible.maxY > bounds.maxY, scenario);
        const checkFit = () => {
          assert.equal(wb.activeViewPreset, viewPreset, scenario);
          assert.equal(wb.targetCameraYaw, 0.67, scenario);
          assert.equal(wb.targetCameraPitch, 0.63, scenario);
          assert.equal(wb.targetZoom, expected.targetZoom, scenario);
          assert.equal(wb.targetPanX, expected.targetPanX, scenario);
          assert.equal(wb.targetPanY, expected.targetPanY, scenario);
        };
        resetCameraViewAndFit();
        checkFit();
        resetCameraViewAndFit(false);
        checkFit();
        wb.targetZoom = 1;
        wb.targetPanX = 0;
        readout.onclick({ stopPropagation() {} } as MouseEvent);
        checkFit();
        const floor = expected.targetZoom * 0.9;
        assert.ok(Math.abs(coldFloor - floor) < 1e-12, scenario);
        const beforeWheel = nodeReads;
        assert.ok(Math.abs(resolveCanvasWheelMinZoom(880, 720) - floor) < 1e-12, scenario);
        assert.ok(resolveCanvasWheelMinZoom(670, 450) < floor, scenario);
        // Exercise the real wheel binding after the camera reaches the fitted pose.
        wb.panX = wb.targetPanX;
        wb.panY = wb.targetPanY;
        wb.zoom = wb.targetZoom;
        wb.cameraYaw = wb.targetCameraYaw;
        wb.cameraPitch = wb.targetCameraPitch;
        for (let tick = 0; tick < 12; tick++) {
          wheel({ clientX: 541, clientY: 417, deltaY: 240, deltaMode: 0, ctrlKey: tick % 2 === 1,
            preventDefault() {} } as WheelEvent);
        }
        assert.ok(Math.abs(wb.targetZoom - floor) < 1e-12, scenario);
        assert.equal(wb.zoomAnchorScreenX, 521);
        assert.equal(wb.zoomAnchorScreenY, 377);
        assert.equal(nodeReads, beforeWheel, "resizing and scrolling reuse the projected scene bounds");
        resetCameraViewAndFit(true);
        assert.equal(wb.activeViewMode, viewMode, scenario);
        assert.equal(isVolumetric3DSceneActive(), viewPreset === "3d_space_horizon", scenario);
        if (viewMode === "3d") {
          assert.notEqual(wb.targetCameraYaw, 0.67, scenario);
          assert.notEqual(wb.targetCameraPitch, 0.63, scenario);
        }
        wb.customNodePosMap.delete(key);
      }
    }
  } finally {
    releaseHoverPeekGestureSuppression();
    if (previousDocument === undefined) delete host.document;
    else host.document = previousDocument;
    for (const key of wb.customNodePosMap.keys()) {
      if (key.startsWith(project + "::")) wb.customNodePosMap.delete(key);
    }
    setHeadlessTestSnapshot(previousSnapshot, { clearPersistedProjectId: project });
    applyPersistedCanvasViewportState(before);
  }
});

test("Three-Tier Epistemic Funnel: tokenizes - @source: citations, parses specs, creates source notes, and extracts nodes into cases", async () => {
  const { parseSourceCitationSpec } = await import("./browserEntry.ts");

  // 1. CodeMirror 6 Live-Preview scanner tokenizes indented `- @source:` provenance lines
  const sourceLine = '  - @source: sources/2026-06-17-w-meeting.md#L6-L10 "6月17日晚间语音通话随记"';
  const tokens = scanKeystaveLineTokens(sourceLine, 0);
  assert.equal(tokens.length, 1);
  assert.equal(tokens[0].kind, "source_ref");
  assert.equal(
    tokens[0].subkind,
    'sources/2026-06-17-w-meeting.md#L6-L10 "6月17日晚间语音通话随记"',
  );

  // 2. parseSourceCitationSpec extracts relPath, startLine, endLine, and optional label
  const parsed = parseSourceCitationSpec(tokens[0].subkind!);
  assert.equal(parsed.relPath, "sources/2026-06-17-w-meeting.md");
  assert.equal(parsed.startLine, 6);
  assert.equal(parsed.endLine, 10);
  assert.equal(parsed.label, "6月17日晚间语音通话随记 (L6-10)");

  // 3. Workbench HUD keeps `#new-source-btn` solely in `SidebarDocsIsland.tsx` and `#create-doc-modal` solely in `CreateDocDialog.tsx` (PIT-02)
  const html = INDEX_HTML;
  const sidebarDocsMarkup = readFileSync(
    new URL("./workbench/ui/SidebarDocsIsland.tsx", import.meta.url),
    "utf8",
  );
  assert.equal(html.includes('id="new-source-btn"'), false);
  assert.ok(sidebarDocsMarkup.includes('id="new-source-btn"'));
  assert.equal(html.includes('id="new-case-btn"'), false);
  assert.equal(html.includes('id="create-doc-modal"'), false);
  assert.equal(html.includes("data-doc-kind-tab="), false);
  assert.equal(html.includes('id="new-doc-linked-case"'), false);
});

test("MCP-first Hijack View dims Built-in Agent when BYOK is unconfigured; direct config.toml api_key, multi-model list, and models.dev / Magpie catalog unlock it", async () => {
  const { getCatalogModelsForProvider } = await import("./index.ts");

  // 1. Unconfigured BYOK keeps Built-in Agent dimmed (`data-byok-ready="false"`) and shows hijack view
  assert.equal(isByokReady({ byok_configured: false, effective_config: { enabled: false } }), false);
  assert.equal(isByokReady({ effective_config: { enabled: false } }), false);
  assert.ok(INDEX_HTML.includes('id="agent-panel-view" data-byok-ready="false"'));
  assert.ok(INDEX_HTML.includes('id="agent-byok-hijack-view"'));
  const launchpadMarkupForHijack = readFileSync(
    new URL("./workbench/ui/AgentLaunchpadIsland.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(launchpadMarkupForHijack.includes("MCP_CLIENT_SPECS.map"));
  assert.ok(MCP_CLIENT_SPECS.some((spec) => spec.kind === "prompt"));
  assert.ok(launchpadMarkupForHijack.includes("data-tool-tab={tab.kind}"));
  assert.ok(launchpadMarkupForHijack.includes("data-tool-panel={tab.kind}"));
  assert.ok(!INDEX_HTML.includes("Windsurf") && !launchpadMarkupForHijack.includes("Windsurf"));

  // 2. Configured BYOK readiness & neutral saved-key placeholder (zero key characters cross host snapshots)
  assert.equal(isByokReady({ byok_configured: true, effective_config: { enabled: true } }), true);
  assert.equal(
    resolveByokApiKeyPlaceholder({ api_key_set: true, api_key_hint: "••••toml" }, "zh", "default"),
    "已保存（留空保持不变）",
  );
  assert.equal(
    resolveByokApiKeyPlaceholder({ api_key_set: true, api_key_hint: "••••toml" }, "en", "default"),
    "Saved (leave empty to keep)",
  );
  assert.equal(resolveByokApiKeyPlaceholder({ api_key_set: false }, "zh", "default"), "default");

  // 2b. Env-var validation and secret storage status labels
  assert.equal(isValidByokEnvVarName(""), true);
  assert.equal(isValidByokEnvVarName("OPENAI_API_KEY"), true);
  assert.equal(isValidByokEnvVarName("sk-123456"), false);
  assert.equal(isValidByokEnvVarName("BAD=NAME"), false);
  assert.equal(
    formatSecretStorageLabel(
      { backend: "macos_keychain", encrypted: true, store_file: "secrets.enc" },
      "key",
      "",
      "en",
    ).encrypted,
    true,
  );
  assert.equal(
    formatSecretStorageLabel(
      { backend: "windows_dpapi", encrypted: true, store_file: "secrets.enc" },
      "key",
      "",
      "zh",
    ).text.includes("Windows DPAPI"),
    true,
  );
  assert.equal(
    formatSecretStorageLabel(
      { backend: "file_0600", encrypted: false, store_file: "secrets.toml", fallback_reason: "headless" },
      "key",
      "",
      "en",
    ).encrypted,
    false,
  );
  assert.equal(
    formatSecretStorageLabel(
      { backend: "file_0600", encrypted: false, store_file: "secrets.toml" },
      "env",
      "OPENAI_API_KEY",
      "en",
    ).envOnly,
    true,
  );
  assert.equal(
    formatSecretStorageLabel(
      {
        backend: "macos_keychain",
        encrypted: true,
        store_file: "secrets.enc",
        error: "macOS Keychain is locked",
      },
      "key",
      "",
      "en",
    ).hasError,
    true,
  );

  // Fetch-models / test-connection controls live in SettingsByokIsland.tsx (PIT-02).
  const byokIslandSource = readFileSync(
    new URL("./workbench/ui/SettingsByokIsland.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(!INDEX_HTML.includes('id="byok-fetch-models-btn"'));
  assert.ok(!INDEX_HTML.includes('id="byok-test-connection-btn"'));
  assert.ok(!INDEX_HTML.includes('id="byok-model-combobox"'));
  assert.ok(!INDEX_HTML.includes('id="byok-model-combobox-toggle"'));
  assert.ok(!INDEX_HTML.includes('id="byok-probe-status"'));
  assert.ok(byokIslandSource.includes('id="byok-fetch-models-btn"'));
  assert.ok(byokIslandSource.includes('id="byok-test-connection-btn"'));
  assert.ok(byokIslandSource.includes('id="byok-probe-status"'));
  assert.ok(byokIslandSource.includes('role="status"'));
  assert.equal(
    byokDraftKey("global", "openai", " https://api.openai.com/v1/ "),
    byokDraftKey("global", "openai", "https://api.openai.com/v1"),
  );
  assert.notEqual(
    byokDraftKey("global", "openai", "https://api.openai.com/v1"),
    byokDraftKey("project", "openai", "https://api.openai.com/v1"),
  );
  assert.deepEqual(describeByokModelList(["a", "b"], "a", "zh"), {
    state: "ok",
    text: "已从服务商获取 2 个模型",
  });
  assert.equal(describeByokModelList(["a"], "z", "en").state, "warn");
  assert.deepEqual(
    describeByokConnectionTest({ ok: true, status: 200, latency_ms: 312, message: "" }, "gpt-4.1", "en"),
    { state: "ok", text: "Connected: gpt-4.1 (312 ms)" },
  );
  assert.deepEqual(
    describeByokConnectionTest({ ok: false, status: 401, latency_ms: 80, message: "bad key" }, "m", "zh"),
    { state: "error", text: "连接失败（HTTP 401）: bad key" },
  );
  // Model picker: the endpoint's list wins and borrows models.dev traits; then models.dev; then bundled.
  const catalog = [
    { id: "deepseek-v4-pro", name: "DeepSeek V4 Pro", reasoning: true, context: 1048576 },
    { id: "deepseek-chat", name: "DeepSeek Chat", reasoning: false, context: 128000 },
  ];
  const bundled = [{ id: "gpt-4.1", name: "GPT-4.1", reasoning: false, context: 1047576 }];
  const fromLive = buildByokModelOptions({
    live: ["deepseek-chat", "local-only"],
    catalog,
    bundled,
    added: ["local-only"],
  });
  assert.deepEqual(
    fromLive.map((o) => [o.id, o.name, o.source, o.added, o.context]),
    [
      ["deepseek-chat", "DeepSeek Chat", "provider", false, 128000],
      ["local-only", "local-only", "provider", true, 0],
    ],
  );
  const fromCatalog = buildByokModelOptions({ live: null, catalog, bundled, added: [] });
  assert.deepEqual(fromCatalog.map((o) => [o.id, o.source, o.reasoning]), [
    ["deepseek-v4-pro", "models.dev", true],
    ["deepseek-chat", "models.dev", false],
  ]);
  assert.equal(buildByokModelOptions({ live: null, catalog: [], bundled, added: [] })[0].source, "bundled");
  // Ids that start with the query rank before ids or names that merely contain it.
  assert.deepEqual(
    filterByokModelOptions(fromCatalog, "chat").map((o) => o.id),
    ["deepseek-chat"],
  );
  assert.deepEqual(
    filterByokModelOptions(
      buildByokModelOptions({ live: ["my-qwen", "qwen3:32b"], catalog: null, bundled: [], added: [] }),
      "QWEN",
    ).map((o) => o.id),
    ["qwen3:32b", "my-qwen"],
  );
  assert.equal(filterByokModelOptions(fromCatalog, "  ").length, 2);
  assert.deepEqual([1048576, 2_000_000, 1_500_000, 128000, 0].map(formatContextWindow), ["1M", "2M", "1.5M", "128K", ""]);
  assert.equal(
    byokCatalogKey("openai-compatible", "https://api.deepseek.com/v1/"),
    byokCatalogKey("openai-compatible", "https://api.deepseek.com/v1"),
  );
  // A dev host built before a command existed gets a rebuild hint instead of the raw IPC error.
  assert.match(
    describeByokHostError("Command byok_list_models not found", "获取模型列表失败", "zh"),
    /重新编译并重启/,
  );
  assert.equal(describeByokHostError("HTTP 401: bad key", "Could not list models", "en"), "Could not list models: HTTP 401: bad key");

  // 3. Verify `@earendil-works/pi-ai` (`models.dev` catalog) supports the supported provider presets.
  const compatCatalog = getCatalogModelsForProvider("openai-compatible");
  const openaiCatalog = getCatalogModelsForProvider("openai");
  assert.ok(compatCatalog.length >= 6);
  assert.ok(openaiCatalog.every((m) => m.provider === "openai"));

  // 4. Verify `shadcn/ui` Editorial Obsidian primitives (`SHADCN_EDITORIAL_OBSIDIAN_TOKENS` & `renderShadcnBadgeHtml`)
  const { SHADCN_EDITORIAL_OBSIDIAN_TOKENS, renderShadcnBadgeHtml } = await import("./index.ts");
  assert.equal(SHADCN_EDITORIAL_OBSIDIAN_TOKENS["--background"], "#0b0b0e");
  assert.equal(SHADCN_EDITORIAL_OBSIDIAN_TOKENS["--popover"], "#0d0d12");
  assert.equal(SHADCN_EDITORIAL_OBSIDIAN_TOKENS["--border"], "#1f1f27");
  assert.equal(SHADCN_EDITORIAL_OBSIDIAN_TOKENS["--primary"], "#faf9f5");
  const badgeHtml = renderShadcnBadgeHtml({
    labelHtml: "<span>gpt-4o-mini · 主模型</span>",
    tone: "emerald",
    active: true,
    dot: true,
    className: "ks-model-chip",
    attrs: 'data-switch-model="gpt-4o-mini"',
  });
  assert.ok(badgeHtml.includes('data-slot="badge"'));
  assert.ok(badgeHtml.includes('data-slot="badge-dot"'));
  assert.equal(badgeHtml.includes("border-left"), false);
});

test("GPU SDF Raymarching Studio Renderer and every built-in theme maintain zero-drift camera ray alignment", async () => {
  const { KeystaveCameraRig3D, KeystaveSdfStudioRenderer } = await import("./index.ts");

  assert.ok(INDEX_HTML.includes('<html lang="zh-CN" data-theme="cosmos" class="dark" data-window-chrome="system">'));
  assert.ok(INDEX_HTML.includes('id="theme-dropdown-wrap"'));
  assert.ok(INDEX_HTML.includes('id="theme-cycle-btn"'));
  assert.ok(INDEX_HTML.includes('id="theme-droplist-menu"'));

  // Verify exact inverse ray math (uv -> pPlane + t * rd) matches KeystaveCameraRig3D.projectPoint
  const rig = new KeystaveCameraRig3D({
    yaw: -0.62,
    pitch: 0.72,
    lookAtX: 420,
    lookAtY: 260,
    lookAtZ: 0,
    orthoBlend: 0.22,
    focalDistance: 1400,
  });

  const perspK = (1.0 - rig.orthoBlend) / Math.max(100, rig.focalDistance);

  for (const [wx, wy, wz] of [
    [280, 190, 0],
    [610, 340, 42],
    [420, 260, -14],
    [150, 480, 28],
  ] as const) {
    const proj = rig.projectPoint(wx, wy, wz);
    const uvx = proj.x - rig.lookAtX;
    const uvy = proj.y - rig.lookAtY;
    const pPlane = [
      rig.lookAtX + uvx * rig.rightAxis[0] + uvy * rig.screenDownAxis[0],
      rig.lookAtY + uvx * rig.rightAxis[1] + uvy * rig.screenDownAxis[1],
      rig.lookAtZ + uvx * rig.rightAxis[2] + uvy * rig.screenDownAxis[2],
    ];
    const slope = [
      rig.depthAxis[0] + perspK * (uvx * rig.rightAxis[0] + uvy * rig.screenDownAxis[0]),
      rig.depthAxis[1] + perspK * (uvx * rig.rightAxis[1] + uvy * rig.screenDownAxis[1]),
      rig.depthAxis[2] + perspK * (uvx * rig.rightAxis[2] + uvy * rig.screenDownAxis[2]),
    ];
    // At depth t = proj.depth along unnormalized slope, pPlane + t * slope must reconstruct (wx, wy, wz)
    const rx = pPlane[0] + proj.depth * slope[0];
    const ry = pPlane[1] + proj.depth * slope[1];
    const rz = pPlane[2] + proj.depth * slope[2];
    assert.ok(Math.hypot(rx - wx, ry - wy, rz - wz) < 1e-5);
  }

  const studio = new KeystaveSdfStudioRenderer();
  assert.ok(studio);
});

test("Unified #scope-toggle-btn toggles project vs file scope and dims/disables non-active documents without hiding them", async () => {
  const {
    toggleCanvasDocScope,
    resolveActiveCanvasDocMatch,
    evaluateCanvasDocScopeItem,
  } = await import("./index.ts");

  // 1. Toggle state transitions cleanly between "project" (全部文档) and "file" (当前文档)
  assert.equal(toggleCanvasDocScope("project"), "file");
  assert.equal(toggleCanvasDocScope("file"), "project");

  // 2. HUD renders unified #scope-dropdown-wrap (toggle + hover-droplist select) and removes legacy dual buttons
  const hudHtml = INDEX_HTML;
  assert.ok(hudHtml.includes('id="scope-dropdown-wrap"'));
  assert.ok(hudHtml.includes('id="scope-toggle-btn"'));
  assert.ok(hudHtml.includes('id="scope-toggle-label"'));
  assert.ok(hudHtml.includes('id="scope-droplist-menu"'));
  assert.ok(hudHtml.includes('data-scope-opt="project"'));
  assert.ok(hudHtml.includes('data-scope-opt="file"'));
  assert.ok(hudHtml.includes('data-file-scope-behavior="dim-and-disable-other-docs"'));
  assert.equal(hudHtml.includes('id="scope-btn-project"'), false);
  assert.equal(hudHtml.includes('id="scope-btn-file"'), false);

  // 3. In "project" mode, all documents are selectable and undimmed
  const files = [
    { id: "c1", rel_path: "cases/c1.md", title: "Case 1", kind: "case" as const },
    { id: "c2", rel_path: "cases/c2.md", title: "Case 2", kind: "case" as const },
    { id: "s1", rel_path: "sources/s1.md", title: "Source 1", kind: "source" as const },
  ];
  const activeRelPath = "cases/c1.md";
  const activeMatch = resolveActiveCanvasDocMatch(activeRelPath, files);
  assert.ok(activeMatch.activeCaseId);

  const otherDoc = files.find((f) => f.kind !== "source" && f.rel_path !== activeRelPath);
  assert.ok(otherDoc, "expected at least one non-active canvas document");

  const projScopeActive = evaluateCanvasDocScopeItem(
    "project",
    activeMatch.activeCaseId!,
    activeRelPath,
    activeRelPath,
    files,
  );
  assert.deepEqual(projScopeActive, {
    isActiveDoc: true,
    isDimmedOtherDoc: false,
    isSelectable: true,
  });

  const projScopeOther = evaluateCanvasDocScopeItem(
    "project",
    otherDoc!.id,
    otherDoc!.rel_path,
    activeRelPath,
    files,
  );
  assert.deepEqual(projScopeOther, {
    isActiveDoc: false,
    isDimmedOtherDoc: false,
    isSelectable: true,
  });

  // 4. In "file" (当前文档) mode, active document remains selectable & undimmed while other documents are dimmed & unselectable
  const fileScopeActive = evaluateCanvasDocScopeItem(
    "file",
    activeMatch.activeCaseId!,
    activeRelPath,
    activeRelPath,
    files,
  );
  assert.deepEqual(fileScopeActive, {
    isActiveDoc: true,
    isDimmedOtherDoc: false,
    isSelectable: true,
  });

  const fileScopeOther = evaluateCanvasDocScopeItem(
    "file",
    otherDoc!.id,
    otherDoc!.rel_path,
    activeRelPath,
    files,
  );
  assert.deepEqual(fileScopeOther, {
    isActiveDoc: false,
    isDimmedOtherDoc: true,
    isSelectable: false,
  });

  // 5. Project Overview has been retired cleanly from markup & stylesheets; right-click "Focus Only This Doc"
  //    in the docs explorer now covers document-scope isolation without duplicate floating chrome
  assert.equal(hudHtml.includes('id="toggle-project-overview-btn"'), false);
  assert.equal(hudHtml.includes('id="project-overview-drawer"'), false);
  assert.equal(WORKBENCH_CSS.includes(".project-overview-drawer"), false);
  // Global unified 4px scrollbar in `tokens.css` (unlayered `*::-webkit-scrollbar*` + Firefox `@supports not selector(::-webkit-scrollbar)` fallback inside `@layer base`)
  assert.ok(WORKBENCH_CSS.includes("scrollbar-color: rgba(255, 255, 255, 0.08) transparent;"));
  assert.ok(WORKBENCH_CSS.includes("background: rgba(255, 255, 255, 0.07);"));

  // 6. Top-right persistent drawer toggle (`#toggle-right-drawer-btn`):
  //    - Supports hover preview when closed + auto-close on mouse leave (unless clicked inside during hover)
  //    - Cycles sequentially through `临时展开 (temporary) → 固定展开 (pinned) → 收起 (closed)`
  //    - Auto-closes on outside click in `temporary` mode, stays open on outside click in `pinned` mode
  //    - Defaults to `temporary` when expanded from non-manual-toggle-button triggers (`expandRightDrawer` / `expand_from_other`) unless `"pinned"` is explicitly declared
  assert.ok(hudHtml.includes('data-drawer-mode="temporary"'));
  assert.ok(hudHtml.includes('data-last-expand-mode="temporary"'));
  assert.ok(hudHtml.includes("drawer-icon-closed"));
  assert.ok(hudHtml.includes("drawer-icon-temporary"));
  assert.ok(hudHtml.includes("drawer-icon-pinned"));
  assert.ok(hudHtml.includes('id="ks-right-drawer-tooltip"'));
  assert.equal(hudHtml.includes('id="right-drawer-mode-label"'), false);
  assert.ok(hudHtml.includes('data-drawer-expand-mode="temporary"'));
  assert.ok(hudHtml.includes('data-drawer-cycle="temporary-pinned-closed"'));

  const {
    stepRightDrawerState,
    stepRightDrawerToggleState,
    expandRightDrawer,
    closeRightDrawer,
    computeDrawerSegSliderStyle,
  } = await import("./index.ts");
  assert.equal(typeof expandRightDrawer, "function");
  assert.equal(typeof closeRightDrawer, "function");
  assert.deepEqual(stepRightDrawerToggleState("canvas", "expanded"), {
    stageMode: "canvas",
    drawerState: "closed",
    isOpen: false,
    expandMode: "pinned",
    lastExpandMode: "pinned",
  });
  assert.deepEqual(stepRightDrawerToggleState("canvas", "closed"), {
    stageMode: "canvas",
    drawerState: "expanded",
    isOpen: true,
    expandMode: "temporary",
    lastExpandMode: "temporary",
  });
  assert.deepEqual(stepRightDrawerToggleState("canvas", "expanded", "temporary"), {
    stageMode: "canvas",
    drawerState: "expanded",
    isOpen: true,
    expandMode: "pinned",
    lastExpandMode: "pinned",
  });
  assert.deepEqual(stepRightDrawerToggleState("preview", "expanded"), {
    stageMode: "canvas",
    drawerState: "closed",
    isOpen: false,
    expandMode: "pinned",
    lastExpandMode: "pinned",
  });

  // Full state machine lifecycle verification (`stepRightDrawerState`)
  let rState: import("./index.ts").RightDrawerOpenState = {
    stageMode: "canvas",
    drawerState: "closed",
    isOpen: false,
    expandMode: "pinned",
    lastExpandMode: "pinned",
    hoverOpen: false,
    hoverClickedInside: false,
  };

  // (a) Hovering `#toggle-right-drawer-btn` when closed opens hover preview; leaving without clicking inside auto-closes
  rState = stepRightDrawerState(rState, "hover_enter");
  assert.equal(rState.isOpen, true);
  assert.equal(rState.hoverOpen, true);
  assert.equal(rState.hoverClickedInside, false);
  rState = stepRightDrawerState(rState, "hover_leave_timeout");
  assert.equal(rState.isOpen, false);
  assert.equal(rState.drawerState, "closed");
  assert.equal(rState.hoverOpen, false);

  // (b) Hovering and clicking inside `#ks-editor-pane` locks the drawer open in `temporary` mode by default so mouse leave does not close it, and outside click closes it
  rState = stepRightDrawerState(rState, "hover_enter");
  rState = stepRightDrawerState(rState, "click_inside");
  assert.equal(rState.isOpen, true);
  assert.equal(rState.hoverOpen, false);
  assert.equal(rState.hoverClickedInside, true);
  assert.equal(rState.expandMode, "temporary");
  rState = stepRightDrawerState(rState, "hover_leave_timeout");
  assert.equal(rState.isOpen, true);
  assert.equal(rState.drawerState, "expanded");
  rState = stepRightDrawerState(rState, "click_outside");
  assert.equal(rState.isOpen, false);
  assert.equal(rState.drawerState, "closed");

  // (c) 3-step sequential cycle on `#toggle-right-drawer-btn`: `closed -> temporary -> pinned -> closed`
  //     (even if `hover_enter` just fired as the pointer entered the button before clicking)
  rState = stepRightDrawerState(rState, "hover_enter");
  rState = stepRightDrawerState(rState, "click_toggle_btn");
  assert.equal(rState.isOpen, true);
  assert.equal(rState.expandMode, "temporary");
  assert.equal(rState.lastExpandMode, "temporary");
  assert.equal(rState.hoverOpen, false);

  // Clicking `#toggle-right-drawer-btn` while in `temporary` mode switches to `pinned` (`固定展开`)
  rState = stepRightDrawerState(rState, "click_toggle_btn");
  assert.equal(rState.isOpen, true);
  assert.equal(rState.expandMode, "pinned");
  assert.equal(rState.lastExpandMode, "pinned");

  // In `pinned` mode, clicking outside does NOT close the drawer; clicking `#toggle-right-drawer-btn` closes it
  rState = stepRightDrawerState(rState, "click_outside");
  assert.equal(rState.isOpen, true);
  assert.equal(rState.drawerState, "expanded");
  rState = stepRightDrawerState(rState, "click_toggle_btn");
  assert.equal(rState.isOpen, false);
  assert.equal(rState.drawerState, "closed");

  // (d) Expanding from any non-manual-toggle-button trigger (`expand_from_other`) defaults to `"temporary"` even after closing from `"pinned"`
  rState = stepRightDrawerState(rState, "expand_from_other");
  assert.equal(rState.isOpen, true);
  assert.equal(rState.expandMode, "temporary");
  assert.equal(rState.lastExpandMode, "temporary");

  // In `temporary` mode, clicking outside auto-closes the drawer
  rState = stepRightDrawerState(rState, "click_outside");
  assert.equal(rState.isOpen, false);
  assert.equal(rState.drawerState, "closed");

  // Unless `"pinned"` is explicitly declared (`stepRightDrawerState(rState, "expand_from_other", "pinned")` / `expandRightDrawer({ mode: "pinned" })`)
  rState = stepRightDrawerState(rState, "expand_from_other", "pinned");
  assert.equal(rState.isOpen, true);
  assert.equal(rState.expandMode, "pinned");
  assert.equal(rState.lastExpandMode, "pinned");

  // (e) An open `pinned` drawer keeps `pinned` across every other open trigger, including an explicit
  //     `"temporary"` request (plugin `activateRightDrawerTab(tab, "temporary")`) and toggle-button hover
  for (const step of [
    () => stepRightDrawerState(rState, "expand_from_other"),
    () => stepRightDrawerState(rState, "expand_from_other", "temporary"),
    () => stepRightDrawerState(rState, "hover_enter"),
    () => stepRightDrawerState(rState, "click_inside", "temporary"),
  ]) {
    rState = step();
    assert.equal(rState.isOpen, true);
    assert.equal(rState.drawerState, "expanded");
    assert.equal(rState.expandMode, "pinned");
    assert.equal(rState.lastExpandMode, "pinned");
    assert.equal(rState.hoverOpen, false);
  }
  // Same in full-bleed `preview` stage mode
  const pinnedInPreview = stepRightDrawerState(
    { ...rState, stageMode: "preview" },
    "expand_from_other",
    "temporary",
  );
  assert.equal(pinnedInPreview.stageMode, "preview");
  assert.equal(pinnedInPreview.expandMode, "pinned");

  // A temporary drawer still honours an explicit mode, and an unclicked hover preview opens as `temporary`
  const tempOpen = stepRightDrawerState(
    stepRightDrawerState(rState, "click_toggle_btn"),
    "expand_from_other",
  );
  assert.equal(tempOpen.expandMode, "temporary");
  assert.equal(stepRightDrawerState(tempOpen, "expand_from_other", "pinned").expandMode, "pinned");
  const hoverPreview = stepRightDrawerState(
    stepRightDrawerState(stepRightDrawerState(tempOpen, "close"), "hover_enter"),
    "expand_from_other",
  );
  assert.equal(hoverPreview.expandMode, "temporary");
  assert.equal(hoverPreview.hoverOpen, false);

  // Unified imperative helpers (`expandRightDrawer` / `closeRightDrawer`)
  const closedViaHelper = closeRightDrawer({ persist: false });
  assert.equal(closedViaHelper.isOpen, false);
  assert.equal(closedViaHelper.drawerState, "closed");
  const defaultExpandedViaHelper = expandRightDrawer({ persist: false });
  assert.equal(defaultExpandedViaHelper.isOpen, true);
  assert.equal(defaultExpandedViaHelper.expandMode, "temporary");
  closeRightDrawer({ persist: false });
  const pinnedExpandedViaHelper = expandRightDrawer({ mode: "pinned", persist: false });
  assert.equal(pinnedExpandedViaHelper.isOpen, true);
  assert.equal(pinnedExpandedViaHelper.expandMode, "pinned");
  assert.equal(expandRightDrawer({ persist: false }).expandMode, "pinned");
  assert.equal(expandRightDrawer({ mode: "temporary", persist: false }).expandMode, "pinned");

  // 7. Drawer header (`#drawer-view-seg`) has no right-side 3-icon action buttons and supports N-button horizontal overflow with hidden scrollbar
  assert.ok(hudHtml.includes('id="drawer-view-seg"'));
  assert.ok(hudHtml.includes('data-overflow-x="scroll-hidden"'));
  assert.equal(hudHtml.includes('id="toggle-raw-yaml-btn"'), false);
  assert.equal(hudHtml.includes('id="drawer-full-preview-btn"'), false);
  assert.equal(hudHtml.includes('id="drawer-collapse-peek-btn"'), false);
  assert.equal(hudHtml.includes('id="agent-new-thread-btn"'), false);
  // Conversations live in the panel's own bar, not in the drawer head.
  const drawerHead = hudHtml.slice(hudHtml.indexOf('<header class="drawer-head">'), hudHtml.indexOf("</header>", hudHtml.indexOf('<header class="drawer-head">')));
  assert.equal(drawerHead.includes("agent-conversations-btn"), false);
  assert.equal(hudHtml.includes('id="agent-focus-mode-btn"'), false);
  assert.equal(hudHtml.includes('id="agent-collapse-btn"'), false);

  const fourTabMetrics = [
    { offsetLeft: 2, offsetWidth: 64 },
    { offsetLeft: 68, offsetWidth: 68 },
    { offsetLeft: 138, offsetWidth: 82 },
    { offsetLeft: 222, offsetWidth: 74 },
  ];
  assert.deepEqual(computeDrawerSegSliderStyle(0, fourTabMetrics), {
    widthPx: 64,
    translateXPx: 2,
  });
  assert.deepEqual(computeDrawerSegSliderStyle(2, fourTabMetrics), {
    widthPx: 82,
    translateXPx: 138,
  });
  assert.equal(computeDrawerSegSliderStyle(4, fourTabMetrics), null);

  // 8. Reset Zoom / Fit View (`resetCameraViewAndFit` & `pivotAroundAnchor: false`) centers the scene
  //    without cursor-anchor zoom drift even after panning thousands of pixels away.
  const {
    stepCriticallyDampedZoomSpring,
    clampExpandedCardBoxInWorld,
    computeSceneTargetWorldBounds,
    resetCameraViewAndFit,
  } = await import("./index.ts");

  const bounds = computeSceneTargetWorldBounds("3d", -0.14, 0.72, 1280 / 800);
  const fitTarget = resetCameraViewAndFit(true, 1280, 800);
  assert.equal(fitTarget.targetZoom, 0.92);
  assert.equal(fitTarget.targetPanX, Math.round(640 - bounds.centerX * 0.92));
  assert.equal(fitTarget.targetPanY, Math.round(400 - bounds.centerY * 0.92));

  const springState = {
    zoom: 0.22,
    targetZoom: fitTarget.targetZoom,
    logZoomVelocity: 0,
    panX: -14000,
    panY: 9600,
    targetPanX: fitTarget.targetPanX,
    targetPanY: fitTarget.targetPanY,
    panVelX: 0,
    panVelY: 0,
    anchorScreenX: 1180,
    anchorScreenY: 740,
    pivotAroundAnchor: false,
  };
  for (let i = 0; i < 180; i++) {
    stepCriticallyDampedZoomSpring(springState, 1 / 60, 14.5, 16.0);
  }
  assert.ok(Math.abs(springState.zoom - 0.92) < 1e-4);
  assert.equal(springState.targetPanX, fitTarget.targetPanX);
  assert.equal(springState.targetPanY, fitTarget.targetPanY);
  assert.ok(Math.abs(springState.panX - fitTarget.targetPanX) < 0.01);
  assert.ok(Math.abs(springState.panY - fitTarget.targetPanY) < 0.01);

  // Bounded card clamping: panning far away (`-15000, 9000`) never detaches an expanded node detail card from its node
  const clampedFar = clampExpandedCardBoxInWorld(
    420,
    260,
    300,
    220,
    1.0,
    1280,
    800,
    -15000,
    9000,
    0.92,
  );
  assert.ok(Math.abs(clampedFar.centerX - 420) <= 300 * 0.52 + 1e-6);
  assert.ok(Math.abs(clampedFar.topY - 260) <= 220 * 0.52 + 1e-6);

  // 9. Two-Layer Bottom Dock (`#aeon-scrubber-dock`):
  //    - Layer 1: Left-side flat tiled feature tabs (`#bottom-dock-tabs`) + Right-side feature summary (`#bottom-dock-summary`)
  //    - Layer 2: Slide-up feature content (`#bottom-dock-content-drawer`) that expands on hover, auto-closes on mouse leave when unclicked,
  //      pins open without closing on inside click, closes on outside click or Escape, and displays full non-truncated timeline item summaries.
  const {
    stepBottomDockOpenState,
    formatTimelineItemSummary,
    resolveTimelineTickIndexFromRatio,
    computeTimelinePlayheadLeftPct,
    stepNodeTemporalTransition,
    shouldExpandNodeDetailCard,
    applyCanvasNodeSelection,
    applyTerritoryDragDelta,
    hitTestTerritoryHeaderBox,
    computeTerritoryCaptionLayout3D,
    computeProjectSpatialLayout,
    resolveAdaptive2DEdgePorts,
    doesCubicBezierIntersectCardBox2D,
    computeObstacleAware2DSpline,
    stepEdgeSplineOffsets2D,
    compute3DElevatedArchSpline,
    stepEdgeSplineOffsets3D,
    setSpatialLayoutAlgorithm,
    setLayoutSpacingPreset,
    LAYOUT_SPACING_PRESETS,
    applyViewPreset,
    cycleViewPresetOrMode,
    VIEW_PRESET_CYCLE_ORDER,
    evaluateViewDimensionTransitionMetrics,
    stepViewDimensionTransition,
    VIEW_DIMENSION_TRANSITION_SEC,
    getCurrentViewDimensionTransitionState,
    getCurrentSettledCanvasViewportState,
    applyPersistedCanvasViewportState,
    saveCanvasViewportStateToStorage,
    loadCanvasViewportStateFromStorage,
    restoreOrFitProjectCanvasViewport,
    KeystaveCameraRig3D,
    getCustomTerritoryOffsetKey,
    computeSceneNodeWeights,
    computeEdgeWeightSalience,
    computeEdgeEndpointFadeProfile,
    sampleEdgeFadeAlphaAtT,
    sampleEdgeParticleWeightAtT,
    edgeParticlePhaseAt,
    EDGE_PARTICLE_SPEED,
    resolveCanvasCursorStyle,
    resolveNodeLinkedSources,
  } = await import("./index.ts");
  let dockState = { hoverOpen: false, pinnedByClick: false, isOpen: false };

  // Hovering into bottom dock expands Layer 2 upward
  dockState = stepBottomDockOpenState(dockState, "hover_enter");
  assert.deepEqual(dockState, { hoverOpen: true, pinnedByClick: false, isOpen: true });

  // Leaving bottom dock without clicking inside auto-closes Layer 2
  dockState = stepBottomDockOpenState(dockState, "hover_leave_timeout");
  assert.deepEqual(dockState, { hoverOpen: false, pinnedByClick: false, isOpen: false });

  // Hovering and clicking inside bottom dock keeps it open (never closes on inside click) and pins it against mouse-leave auto-close
  dockState = stepBottomDockOpenState(dockState, "hover_enter");
  dockState = stepBottomDockOpenState(dockState, "click_inside");
  assert.deepEqual(dockState, { hoverOpen: true, pinnedByClick: true, isOpen: true });
  dockState = stepBottomDockOpenState(dockState, "click_inside");
  assert.deepEqual(dockState, { hoverOpen: true, pinnedByClick: true, isOpen: true });
  dockState = stepBottomDockOpenState(dockState, "hover_leave_timeout");
  assert.deepEqual(dockState, { hoverOpen: false, pinnedByClick: true, isOpen: true });

  // Clicking outside bottom dock closes Layer 2 and clears the pin
  dockState = stepBottomDockOpenState(dockState, "click_outside");
  assert.deepEqual(dockState, { hoverOpen: false, pinnedByClick: false, isOpen: false });

  // While held open (historical slice or default plugin hold), hover-leave keeps Layer 2 open while an explicit outside click closes it cleanly;
  // when `lockOutsideClick` is also true (active timeline auto-playback or opt-in plugin lock), outside clicks keep it open while `dismiss` closes it.
  dockState = stepBottomDockOpenState(dockState, "open", { heldOpen: true });
  assert.deepEqual(dockState, { hoverOpen: false, pinnedByClick: false, isOpen: true });
  dockState = stepBottomDockOpenState(dockState, "hover_leave_timeout", { heldOpen: true });
  assert.deepEqual(dockState, { hoverOpen: false, pinnedByClick: false, isOpen: true });
  dockState = stepBottomDockOpenState(dockState, "click_outside", { heldOpen: true });
  assert.deepEqual(dockState, { hoverOpen: false, pinnedByClick: false, isOpen: false });
  dockState = stepBottomDockOpenState(dockState, "open", {
    heldOpen: true,
    lockOutsideClick: true,
  });
  dockState = stepBottomDockOpenState(dockState, "click_outside", {
    heldOpen: true,
    lockOutsideClick: true,
  });
  assert.deepEqual(dockState, { hoverOpen: false, pinnedByClick: false, isOpen: true });
  dockState = stepBottomDockOpenState(dockState, "dismiss", {
    heldOpen: true,
    lockOutsideClick: true,
  });
  assert.deepEqual(dockState, { hoverOpen: false, pinnedByClick: false, isOpen: false });

  // Full non-truncated timeline item summary (no 14-char hard slice)
  const fullSummary = formatTimelineItemSummary(
    "- [decision:#d-305] @time:2026-06-28 立即冻结算力二期预付款并启动第三方穿行审计",
    "默认截面摘要",
  );
  assert.equal(fullSummary, "立即冻结算力二期预付款并启动第三方穿行审计");

  // Playhead cursor alignment: clicking anywhere inside column i (`[i/N, (i+1)/N)`) resolves to index i
  // (never off-by-one from `Math.round(ratio * (N - 1))`) and centers the vertical playhead on that cell.
  assert.equal(resolveTimelineTickIndexFromRatio(0.12, 6), 0);
  assert.equal(resolveTimelineTickIndexFromRatio(0.31, 6), 1);
  assert.equal(resolveTimelineTickIndexFromRatio(0.69, 6), 4);
  assert.equal(resolveTimelineTickIndexFromRatio(0.95, 6), 5);
  assert.ok(Math.abs(computeTimelinePlayheadLeftPct(0, 6) - (0.5 / 6) * 100) < 1e-6);
  assert.equal(computeTimelinePlayheadLeftPct(2, 6, 200, 100, 600), 41.66666666666667);

  // Smooth per-node temporal transition (`stepNodeTemporalTransition`):
  // - Initial frame snaps directly to target visibility (`1.0` or `0.0`) without startup flicker
  const tInit = stepNodeTemporalTransition(undefined, true, "#10b981", 1 / 60);
  assert.deepEqual(tInit, { presence: 1.0, pulse: 0.0, accentHex: "#10b981" });
  // - Scrubbing backward to before a node's creation smoothly interpolates `presence` toward `0.0` (never hard-pops in 1 frame)
  const tFadeStep = stepNodeTemporalTransition(
    { presence: 1.0, pulse: 1.0, accentHex: "#10b981" },
    false,
    "#f43f5e",
    1 / 60,
  );
  assert.ok(tFadeStep.presence > 0.7 && tFadeStep.presence < 0.9, "presence smoothly fades out");
  assert.ok(tFadeStep.pulse > 0.9 && tFadeStep.pulse < 1.0, "slice pulse smoothly decays");
  assert.notEqual(tFadeStep.accentHex, "#10b981", "status accent color smoothly morphs");
  assert.notEqual(tFadeStep.accentHex, "#f43f5e", "status accent color does not snap in 1 frame");
  // - Camera-lead hold (`holdSec`) freezes pre-step `presence`, `accentHex`, and `heldStatus` while the camera glides in,
  //   then ignites `pendingPulse` and starts morphing once `holdSec` expires (or cancels immediately if reversed back)
  const tHeldAppear1 = stepNodeTemporalTransition(
    {
      presence: 0.0,
      pulse: 0.0,
      accentHex: "#10b981",
      holdSec: 0.05,
      pendingPulse: 1.0,
    },
    true,
    "#10b981",
    0.02,
  );
  assert.equal(tHeldAppear1.presence, 0.0, "appearing node stays at 0 presence while camera leads");
  assert.equal(tHeldAppear1.pulse, 0.0, "pendingPulse is deferred until camera arrives");
  assert.ok(Math.abs((tHeldAppear1.holdSec ?? 0) - 0.03) < 1e-6);
  const tHeldAppear2 = stepNodeTemporalTransition(tHeldAppear1, true, "#10b981", 0.04);
  assert.ok(tHeldAppear2.presence > 0.05 && tHeldAppear2.presence < 0.4, "node begins appearing once holdSec finishes");
  assert.ok(tHeldAppear2.pulse > 0.9, "pendingPulse ignites right as node begins appearing");
  assert.equal(tHeldAppear2.holdSec, undefined);
  assert.equal(tHeldAppear2.pendingPulse, undefined);

  const tHeldVanish = stepNodeTemporalTransition(
    {
      presence: 1.0,
      pulse: 0.0,
      accentHex: "#f43f5e",
      holdSec: 0.06,
      heldStatus: "falsified",
    },
    false,
    "#10b981",
    0.02,
  );
  assert.equal(tHeldVanish.presence, 1.0, "disappearing node stays solid while camera glides to it");
  assert.equal(tHeldVanish.heldStatus, "falsified", "pre-step status held until holdSec expires");
  assert.equal(tHeldVanish.accentHex, "#f43f5e", "pre-step accent held until holdSec expires");
  const tReverted = stepNodeTemporalTransition(tHeldVanish, true, "#f43f5e", 0.02);
  assert.equal(tReverted.holdSec, undefined, "reversing back to held state cancels hold immediately");
  assert.equal(tReverted.presence, 1.0);

  // 10. Normal Click vs Shift+Click Detail Card Persistence, Linked @source Extraction & Drag Cursor State:
  // (a) Hover expands detail card; normal click (`isShiftPinned = false`) does NOT pin detail card once hover leaves
  assert.equal(
    shouldExpandNodeDetailCard({
      isSelectable: true,
      isHovered: true,
      isSelected: false,
      isShiftPinned: false,
    }),
    true,
  );
  assert.equal(
    shouldExpandNodeDetailCard({
      isSelectable: true,
      isHovered: false,
      isSelected: true,
      isShiftPinned: false,
    }),
    false,
  );
  // (b) Shift+Click (`isShiftPinned = true`) pins detail card open even after hover leaves
  assert.equal(
    shouldExpandNodeDetailCard({
      isSelectable: true,
      isHovered: false,
      isSelected: true,
      isShiftPinned: true,
    }),
    true,
  );
  // (b2) Shift+Click Multi-Selection (`applyCanvasNodeSelection`):
  //      - Normal click (`shiftKey = false`) selects ONLY the clicked node (`selectedNodeIds: ["n-101"]`) and leaves `pinnedDetailNodeIds: []`
  let selState = applyCanvasNodeSelection(
    { focusedNodeId: null, selectedNodeIds: [], pinnedDetailNodeIds: [] },
    "#n-101",
    false,
  );
  assert.deepEqual(selState, {
    focusedNodeId: "n-101",
    selectedNodeIds: ["n-101"],
    pinnedDetailNodeIds: [],
  });
  //      - Shift+Click (`shiftKey = true`) on a second node (`#n-102`) preserves `#n-101`, adds `#n-102`, and pins both detail cards open without lighting up unselected nodes
  selState = applyCanvasNodeSelection(selState, "#n-102", true);
  assert.deepEqual(selState, {
    focusedNodeId: "n-102",
    selectedNodeIds: ["n-101", "n-102"],
    pinnedDetailNodeIds: ["n-101", "n-102"],
  });
  //      - Shift+Click on a third node (`#d-103`) accumulates into the multi-selection set
  selState = applyCanvasNodeSelection(selState, "d-103", true);
  assert.deepEqual(selState, {
    focusedNodeId: "d-103",
    selectedNodeIds: ["n-101", "n-102", "d-103"],
    pinnedDetailNodeIds: ["n-101", "n-102", "d-103"],
  });
  //      - Shift+Click on an already pinned/selected node (`#n-102`) toggles (deselects & unpins) that node
  selState = applyCanvasNodeSelection(selState, "#n-102", true);
  assert.deepEqual(selState, {
    focusedNodeId: "d-103",
    selectedNodeIds: ["n-101", "d-103"],
    pinnedDetailNodeIds: ["n-101", "d-103"],
  });
  //      - Subsequent normal click (`shiftKey = false`) on `#e-201` replaces the multi-selection with single unpinned selection
  selState = applyCanvasNodeSelection(selState, "#e-201", false);
  assert.deepEqual(selState, {
    focusedNodeId: "e-201",
    selectedNodeIds: ["e-201"],
    pinnedDetailNodeIds: [],
  });
  //      - Clicking empty canvas (`null`) clears all selection and pins
  selState = applyCanvasNodeSelection(selState, null, false);
  assert.deepEqual(selState, {
    focusedNodeId: null,
    selectedNodeIds: [],
    pinnedDetailNodeIds: [],
  });

  // (b3) Endpoint-Aware Edge Highlight Fade-Out (`computeEdgeEndpointFadeProfile`):
  //      - When source node is highlighted (`sourceEmphMix = 1.0`) and target node is unhighlighted (`targetEmphMix = 0.0`),
  //        the edge highlight is full at source (`startAlpha = 0.94`) and smoothly fades out toward target (`endAlpha = 0.14`),
  //        and comet particle weight dissolves from `1.0` at source to `0.0` at target.
  const fadeOutToTarget = computeEdgeEndpointFadeProfile({
    sourceEmphMix: 1.0,
    targetEmphMix: 0.0,
    peakAlpha: 0.94,
    unhighlightedAlpha: 0.14,
  });
  assert.equal(fadeOutToTarget.fadesTowardTarget, true);
  assert.equal(fadeOutToTarget.fadesTowardSource, false);
  assert.ok(Math.abs(fadeOutToTarget.startAlpha - 0.94) < 1e-6);
  assert.ok(Math.abs(fadeOutToTarget.endAlpha - 0.14) < 1e-6);
  assert.ok(fadeOutToTarget.midAlpha > fadeOutToTarget.endAlpha && fadeOutToTarget.midAlpha < fadeOutToTarget.startAlpha);
  assert.equal(sampleEdgeParticleWeightAtT(fadeOutToTarget, 0.0), 1.0);
  assert.equal(sampleEdgeParticleWeightAtT(fadeOutToTarget, 1.0), 0.0);
  assert.ok(sampleEdgeFadeAlphaAtT(fadeOutToTarget, 0.82) < fadeOutToTarget.midAlpha);

  //      - When target node is highlighted (`targetEmphMix = 1.0`) and source node is unhighlighted (`sourceEmphMix = 0.0`),
  //        the edge fades out toward source (`startAlpha = 0.14`) and is full at target (`endAlpha = 0.94`).
  const fadeOutToSource = computeEdgeEndpointFadeProfile({
    sourceEmphMix: 0.0,
    targetEmphMix: 1.0,
    peakAlpha: 0.94,
    unhighlightedAlpha: 0.14,
  });
  assert.equal(fadeOutToSource.fadesTowardSource, true);
  assert.equal(fadeOutToSource.fadesTowardTarget, false);
  assert.ok(Math.abs(fadeOutToSource.startAlpha - 0.14) < 1e-6);
  assert.ok(Math.abs(fadeOutToSource.endAlpha - 0.94) < 1e-6);
  assert.equal(sampleEdgeParticleWeightAtT(fadeOutToSource, 0.0), 0.0);
  assert.equal(sampleEdgeParticleWeightAtT(fadeOutToSource, 1.0), 1.0);

  //      - Comet particle position is a function of time + a stable per-edge offset only: selecting or hovering
  //        an endpoint (which ramps `smoothHighlight`) must not move or re-time particles, however long the app ran.
  assert.equal(edgeParticlePhaseAt.length, 1);
  for (const tick of [0, 3.7, 600, 86_400.25]) {
    const phase = edgeParticlePhaseAt(tick, 0.38);
    assert.ok(phase >= 0 && phase < 1);
    assert.ok(Math.abs(phase - ((tick * EDGE_PARTICLE_SPEED + 0.38) % 1)) < 1e-9);
    // One frame later the particle advances by exactly `dt * speed` (no highlight-driven jump)
    const next = edgeParticlePhaseAt(tick + 1 / 60, 0.38);
    const step = (next - phase + 1) % 1;
    assert.ok(Math.abs(step - EDGE_PARTICLE_SPEED / 60) < 1e-6);
  }
  assert.ok(edgeParticlePhaseAt(0, -0.25) >= 0);

  //      - When BOTH connected endpoints are highlighted (`sourceEmphMix = 1.0`, `targetEmphMix = 1.0`),
  //        the entire edge remains fully highlighted end-to-end with zero fade-out.
  const bothHighlighted = computeEdgeEndpointFadeProfile({
    sourceEmphMix: 1.0,
    targetEmphMix: 1.0,
    peakAlpha: 0.96,
    unhighlightedAlpha: 0.14,
  });
  assert.equal(bothHighlighted.fadesTowardSource, false);
  assert.equal(bothHighlighted.fadesTowardTarget, false);
  assert.ok(Math.abs(bothHighlighted.startAlpha - 0.96) < 1e-6);
  assert.ok(Math.abs(bothHighlighted.midAlpha - 0.96) < 1e-6);
  assert.ok(Math.abs(bothHighlighted.endAlpha - 0.96) < 1e-6);
  assert.equal(sampleEdgeParticleWeightAtT(bothHighlighted, 0.5), 1.0);
  // (c) Linked @source extraction from `node.sources` and inline `@source:` tokens
  const linkedSources = resolveNodeLinkedSources({
    sources: [
      'sources/2026-06-26-due-diligence-raw.md#L6-L9 "第三方资信穿透核查底稿"',
    ],
    content: "尽调发现资质造假 @source:sources/2026-06-17-w-meeting.md#L6-L10",
  });
  assert.equal(linkedSources.length, 2);
  assert.equal(linkedSources[0].relPath, "sources/2026-06-26-due-diligence-raw.md");
  assert.equal(linkedSources[0].startLine, 6);
  assert.equal(linkedSources[0].endLine, 9);
  assert.equal(linkedSources[0].label, "第三方资信穿透核查底稿 (L6-9)");
  assert.equal(linkedSources[1].relPath, "sources/2026-06-17-w-meeting.md");

  // (d) Dragging cursor immediately resolves to `"grabbing"` on drag start and during drag
  assert.equal(
    resolveCanvasCursorStyle({
      isDraggingCanvas: true,
      isOrbitDragging: false,
      isDraggingNode: false,
      isHoveringSourceChip: false,
      isHoveringNode: false,
    }),
    "grabbing",
  );
  assert.equal(
    resolveCanvasCursorStyle({
      isDraggingCanvas: false,
      isOrbitDragging: true,
      isDraggingNode: false,
      isHoveringSourceChip: false,
      isHoveringNode: false,
    }),
    "grabbing",
  );
  assert.equal(
    resolveCanvasCursorStyle({
      isDraggingCanvas: false,
      isOrbitDragging: false,
      isDraggingNode: true,
      isHoveringSourceChip: true,
      isHoveringNode: true,
    }),
    "grabbing",
  );
  assert.equal(
    resolveCanvasCursorStyle({
      isDraggingCanvas: false,
      isOrbitDragging: false,
      isDraggingNode: false,
      isDraggingTerritory: true,
      isHoveringSourceChip: false,
      isHoveringTerritoryHeader: true,
      isHoveringNode: false,
    }),
    "grabbing",
  );
  assert.equal(
    resolveCanvasCursorStyle({
      isDraggingCanvas: false,
      isOrbitDragging: false,
      isDraggingNode: false,
      isHoveringSourceChip: false,
      isHoveringTerritoryHeader: true,
      isHoveringNode: false,
    }),
    "grab",
  );
  assert.equal(
    resolveCanvasCursorStyle({
      isDraggingCanvas: false,
      isOrbitDragging: false,
      isDraggingNode: false,
      isHoveringSourceChip: true,
      isHoveringNode: true,
    }),
    "pointer",
  );
  assert.equal(
    resolveCanvasCursorStyle({
      isDraggingCanvas: false,
      isOrbitDragging: false,
      isDraggingNode: false,
      isHoveringSourceChip: false,
      isHoveringNode: true,
    }),
    "grab",
  );

  // (e) Territory Title Header Hit-Testing & Whole-Territory Rigid Dragging (`hitTestTerritoryHeaderBox`, `applyTerritoryDragDelta`):
  //     - In 2D mode, hits inside the top 46px header band and misses below the header band
  const sampleTerrBox2d = {
    isSelectable: true,
    wx: 100,
    wy: 200,
    ww: 480,
    wh: 260,
    headerWx: 100,
    headerWy: 200,
    headerWw: 480,
    headerWh: 46,
  };
  assert.equal(hitTestTerritoryHeaderBox(sampleTerrBox2d, 240, 224, "2d"), true);
  assert.equal(hitTestTerritoryHeaderBox(sampleTerrBox2d, 240, 310, "2d"), false);
  assert.equal(
    hitTestTerritoryHeaderBox({ ...sampleTerrBox2d, isSelectable: false }, 240, 224, "2d"),
    false,
  );
  //     - In 3D mode, hits the ground-plane title strip (`groundMinY .. groundMinY + 56`) when affine fields are omitted
  const sampleTerrBox3d = {
    ...sampleTerrBox2d,
    groundMinX: 300,
    groundMinY: 120,
    groundMaxX: 840,
    groundMaxY: 460,
  };
  assert.equal(
    hitTestTerritoryHeaderBox(sampleTerrBox3d, 0, 0, "3d", { wx: 520, wy: 148 }),
    true,
  );
  assert.equal(
    hitTestTerritoryHeaderBox(sampleTerrBox3d, 0, 0, "3d", { wx: 520, wy: 240 }),
    false,
  );

  //     - Perspective-blended `KeystaveCameraRig3D.unprojectPointToGround` exactly inverts `projectPoint` (`< 1e-6` error)
  //       even for distant territories far from `lookAt = (620, 320)`, and `computeTerritoryCaptionLayout3D` + `hitTestTerritoryHeaderBox`
  //       match the rendered 3D title pill with 0.00px offset across all zoom levels, pan offsets, and camera angles
  for (const [yaw, pitch] of [
    [-0.14, 0.72],
    [-0.48, 0.44],
    [0.52, 0.65],
    [0.0, 0.92],
  ] as const) {
    const rig3d = new KeystaveCameraRig3D({
      yaw,
      pitch,
      lookAtX: 620,
      lookAtY: 320,
      orthoBlend: 0.42,
    });
    for (const [wx, wy, wz] of [
      [1840, -620, 0],
      [-920, 1450, 0],
      [1480, 1180, 0.5],
      [120, -480, 0.5],
    ] as const) {
      const proj = rig3d.projectPoint(wx, wy, wz);
      const unproj = rig3d.unprojectPointToGround(proj.x, proj.y, wz);
      assert.ok(
        Math.hypot(unproj.wx - wx, unproj.wy - wy) < 1e-6,
        `unprojectPointToGround round-trip error < 1e-6 at (${wx}, ${wy}, ${wz})`,
      );
    }

    const layout3d = computeTerritoryCaptionLayout3D(
      null,
      1420,
      860,
      2060,
      rig3d,
      "2025 W 合伙立项与止损复盘",
      8,
    );
    const affineBox3d = {
      isSelectable: true,
      wx: layout3d.headerWx,
      wy: layout3d.headerWy,
      ww: layout3d.headerWw,
      wh: layout3d.headerWh,
      headerWx: layout3d.headerWx,
      headerWy: layout3d.headerWy,
      headerWw: layout3d.headerWw,
      headerWh: layout3d.headerWh,
      headerOriginX: layout3d.originX,
      headerOriginY: layout3d.originY,
      headerTx: layout3d.tx,
      headerTy: layout3d.ty,
      headerBx: layout3d.bx,
      headerBy: layout3d.by,
      headerLocalMinX: layout3d.localMinX,
      headerLocalMaxX: layout3d.localMaxX,
      headerLocalMinY: layout3d.localMinY,
      headerLocalMaxY: layout3d.localMaxY,
    };

    // Center of rendered title pill (`localX = pillW * 0.4, localY = 13`) must hit at any zoom (`0.25 .. 2.5`) and pan
    for (const [z, pX, pY] of [
      [0.25, -420, 180],
      [0.92, 54, 38],
      [2.4, -1680, -940],
    ] as const) {
      const localCenterX = layout3d.pillW * 0.4;
      const localCenterY = 13;
      const worldX =
        layout3d.originX + layout3d.tx * localCenterX + layout3d.bx * localCenterY;
      const worldY =
        layout3d.originY + layout3d.ty * localCenterX + layout3d.by * localCenterY;
      const screenX = worldX * z + pX;
      const screenY = worldY * z + pY;
      const worldFromScreenX = (screenX - pX) / z;
      const worldFromScreenY = (screenY - pY) / z;
      assert.equal(
        hitTestTerritoryHeaderBox(affineBox3d, worldFromScreenX, worldFromScreenY, "3d"),
        true,
      );

      // Point 18px below the pill (`localY = 42`) or to the right of the pill (`localX = pillW + 24`) must miss
      const belowWorldX = layout3d.originX + layout3d.tx * localCenterX + layout3d.bx * 42;
      const belowWorldY = layout3d.originY + layout3d.ty * localCenterX + layout3d.by * 42;
      assert.equal(
        hitTestTerritoryHeaderBox(affineBox3d, belowWorldX, belowWorldY, "3d"),
        false,
      );
      const rightWorldX =
        layout3d.originX + layout3d.tx * (layout3d.pillW + 24) + layout3d.bx * 13;
      const rightWorldY =
        layout3d.originY + layout3d.ty * (layout3d.pillW + 24) + layout3d.by * 13;
      assert.equal(
        hitTestTerritoryHeaderBox(affineBox3d, rightWorldX, rightWorldY, "3d"),
        false,
      );
    }
  }
  //     - Dragging a territory by `(dWx, dWy)` translates both the territory origin offset AND any custom-dragged nodes inside it
  const terrOffsets = new Map<string, { dx: number; dy: number }>();
  const customNodes = new Map<string, { wx: number; wy: number }>();
  const dragRes = applyTerritoryDragDelta(
    {
      caseId: "2025-w-partnership",
      mode: "2d",
      startOffsetDx: 20,
      startOffsetDy: -10,
      startCustomNodes: [
        { customKey: "proj::dag_layered::2d::n-101::main", startWx: 340, startWy: 180 },
      ],
    },
    125.4,
    -64.8,
    terrOffsets,
    customNodes,
  );
  assert.deepEqual(dragRes, { nextOffsetDx: 145, nextOffsetDy: -75 });
  assert.deepEqual(terrOffsets.get(getCustomTerritoryOffsetKey("2025-w-partnership", "2d")), {
    dx: 145,
    dy: -75,
  });
  assert.deepEqual(customNodes.get("proj::dag_layered::2d::n-101::main"), {
    wx: 465,
    wy: 115,
  });

  // (f) Node Structural Weight (`computeSceneNodeWeights`) & Edge Salience (`computeEdgeWeightSalience`):
  //     - Evaluates 1-hop degree (65%), 2-hop neighborhood relational density (25%), and semantic/cross-doc bonus (10%)
  //     - Log-damps weights into `[0 .. 1]`, scaling 2D cards (`0.95 .. 1.10`) and 3D sculptures (`0.88 .. 1.35`)
  const weightSampleNodes = [
    { node_id: "#d-hub-a", case_id: "case-a", class: "decision", kind: "decision", sources: ["sources/a.md#L1-L4"] },
    { node_id: "#p-hub-b", case_id: "case-b", class: "principle", kind: "principle" },
    { node_id: "#n-bridge", case_id: "case-a", class: "claim", kind: "note" },
    { node_id: "#n-isolated-pair", case_id: "case-c", class: "claim", kind: "note" },
    { node_id: "#f-leaf-1", case_id: "case-a", class: "evidence", kind: "fact" },
    { node_id: "#f-leaf-2", case_id: "case-a", class: "evidence", kind: "fact" },
    { node_id: "#f-leaf-3", case_id: "case-b", class: "evidence", kind: "fact" },
    { node_id: "#f-leaf-4", case_id: "case-c", class: "evidence", kind: "fact" },
    { node_id: "#f-leaf-5", case_id: "case-c", class: "evidence", kind: "fact" },
  ];
  const weightSampleEdges = [
    { source_id: "#f-leaf-1", target_id: "#d-hub-a", polarity: "positive" },
    { source_id: "#f-leaf-2", target_id: "#d-hub-a", polarity: "positive" },
    { source_id: "#d-hub-a", target_id: "#n-bridge", polarity: "positive" },
    { source_id: "#n-bridge", target_id: "#p-hub-b", polarity: "positive" },
    { source_id: "#d-hub-a", target_id: "#p-hub-b", polarity: "positive" },
    { source_id: "#f-leaf-3", target_id: "#p-hub-b", polarity: "positive" },
    // `#n-isolated-pair` also has 2 edges, but only to degree-1 leaves (`#f-leaf-4`, `#f-leaf-5`)
    { source_id: "#f-leaf-4", target_id: "#n-isolated-pair", polarity: "positive" },
    { source_id: "#f-leaf-5", target_id: "#n-isolated-pair", polarity: "positive" },
  ];
  const weightMap = computeSceneNodeWeights(weightSampleNodes, weightSampleEdges);
  const wHubA = weightMap.get("d-hub-a")!;
  const wHubB = weightMap.get("p-hub-b")!;
  const wBridge = weightMap.get("n-bridge")!;
  const wIsoPair = weightMap.get("n-isolated-pair")!;
  const wLeaf1 = weightMap.get("f-leaf-1")!;

  assert.ok(wHubA.weight > wLeaf1.weight);
  assert.ok(wHubA.scale3d > 1.2 && wLeaf1.scale3d < 1.05);
  assert.ok(wHubA.scale2d > wLeaf1.scale2d);
  // `#n-bridge` (degree 2, connected to two hubs + cross-doc) outweighs `#n-isolated-pair` (degree 2, connected only to leaves)
  assert.equal(wBridge.totalDeg, 2);
  assert.equal(wIsoPair.totalDeg, 2);
  assert.ok(wBridge.twoHopNeighborScore > wIsoPair.twoHopNeighborScore);
  assert.ok(wBridge.weight > wIsoPair.weight);

  //     - Edge connecting two hubs (`Hub-to-Hub` Arterial Backbone) has much stronger width & idle boost than `Leaf-to-Leaf`
  const backboneSalience = computeEdgeWeightSalience(wHubA.weight, wHubB.weight);
  const leafBranchSalience = computeEdgeWeightSalience(wHubA.weight, wLeaf1.weight);
  const minorEdgeSalience = computeEdgeWeightSalience(wLeaf1.weight, wIsoPair.weight);
  assert.ok(backboneSalience.backboneWeight > leafBranchSalience.backboneWeight);
  assert.ok(backboneSalience.widthBoost3d > leafBranchSalience.widthBoost3d);
  assert.ok(leafBranchSalience.hubTouchWeight > minorEdgeSalience.hubTouchWeight);

  //     - Idle `Hub-to-Leaf` edge tapers from the hub root (`startAlpha > endAlpha`) so large hubs radiate without hairball clutter
  const idleHubToLeafProfile = computeEdgeEndpointFadeProfile({
    sourceEmphMix: 0,
    targetEmphMix: 0,
    peakAlpha: 0.48,
    unhighlightedAlpha: 0.18,
    sourceNodeWeight: 0.95,
    targetNodeWeight: 0.12,
  });
  assert.ok(idleHubToLeafProfile.startAlpha > idleHubToLeafProfile.endAlpha);
  assert.equal(idleHubToLeafProfile.fadesTowardTarget, true);

  // (g) Multi-Algorithm Non-Overlapping Spatial Layout (`computeProjectSpatialLayout`) & Re-Click Reset (`setSpatialLayoutAlgorithm`):
  //     - Re-clicking the already-selected layout resets custom dragged positions (`switched: false, resetPositions: true`)
  //     - Clicking a different layout switches layouts (`switched: true, resetPositions: false`)
  const switchToChrono = setSpatialLayoutAlgorithm("chronological", false);
  assert.deepEqual(switchToChrono, {
    switched: true,
    resetPositions: false,
    activeAlgo: "chronological",
  });
  const reclickChrono = setSpatialLayoutAlgorithm("chronological", false);
  assert.deepEqual(reclickChrono, {
    switched: false,
    resetPositions: true,
    activeAlgo: "chronological",
  });
  const switchBackDag = setSpatialLayoutAlgorithm("dag_layered", false);
  assert.deepEqual(switchBackDag, {
    switched: true,
    resetPositions: false,
    activeAlgo: "dag_layered",
  });

  //     - Across all 4 layout algorithms (`dag_layered`, `chronological`, `radial_hub`, `compact_matrix`) and both `2d` and `3d`:
  //       zero intra-territory node overlaps and zero inter-territory island overlaps, even for same-tier nodes
  //       (`decision` + `outcome`, multiple `principle` nodes, narrative `canon`/`scene`/`foreshadow`, and dense 16-node cases)
  const layoutTestFiles = [
    { id: "case-pricing", rel_path: "cases/case-pricing.md", title: "Pricing Reset", kind: "case" as const, node_count: 9 },
    { id: "case-lore", rel_path: "cases/case-lore.md", title: "Orion Lore", kind: "case" as const, node_count: 6 },
    { id: "case-dense", rel_path: "cases/case-dense.md", title: "Stress Batch", kind: "case" as const, node_count: 16 },
    { id: "prin-core", rel_path: "principles/core.md", title: "Core Principles", kind: "principle" as const, node_count: 3 },
    { id: "prin-arch", rel_path: "principles/arch.md", title: "Arch Principles", kind: "principle" as const, node_count: 3 },
  ];
  const makeNode = (
    id: string,
    caseId: string,
    nodeType: string,
    layer: number,
    idx: number,
  ) => ({
    node_id: `#${id}`,
    branch_id: "main",
    case_id: caseId,
    tier: caseId.startsWith("prin-") ? "principle" : "case",
    track: "Core",
    rank: layer >= 5 ? 6 : layer,
    kind: nodeType,
    class: (
      layer === 1
        ? "evidence"
        : layer === 2
          ? "claim"
          : layer === 3
            ? "question"
            : layer === 4
              ? "decision"
              : nodeType === "outcome" || nodeType === "payoff"
                ? "outcome"
                : "principle"
    ) as import("./types.ts").NodeClass,
    status: "active",
    mesh_shape: "octahedron",
    event_time: `2026-01-${String((idx % 28) + 1).padStart(2, "0")}`,
    recorded_at: `2026-01-${String((idx % 28) + 1).padStart(2, "0")}`,
    invalidated_at: null,
    content: `Node ${id}`,
    line_number: idx + 1,
    sources: [],
    pos_2d: { x: 0, y: 0, z: 0 },
    pos_2_5d: { x: 0, y: 0, z: 0 },
    pos_3d: { x: 0, y: 0, z: 0 },
  });
  const layoutTestNodes = [
    // `case-pricing`: multiple facts, notes, decisions, and outcome that previously collided at `Math.floor(localIdx / 2)`
    makeNode("f-101", "case-pricing", "fact", 1, 0),
    makeNode("i-201", "case-pricing", "idea", 3, 1),
    makeNode("n-301", "case-pricing", "note", 2, 2),
    makeNode("d-401", "case-pricing", "decision", 4, 3),
    makeNode("f-102", "case-pricing", "fact", 1, 4),
    makeNode("n-302", "case-pricing", "note", 2, 5),
    makeNode("d-402", "case-pricing", "decision", 4, 6),
    makeNode("o-501", "case-pricing", "outcome", 5, 7),
    // `case-lore`: narrative node types (`canon`, `scene`, `foreshadow`, `world_lore`, `draft`, `payoff`)
    makeNode("c-801", "case-lore", "canon", 1, 0),
    makeNode("s-901", "case-lore", "scene", 4, 1),
    makeNode("fo-701", "case-lore", "foreshadow", 2, 2),
    makeNode("l-801", "case-lore", "world_lore", 2, 3),
    makeNode("dr-701", "case-lore", "draft", 3, 4),
    makeNode("po-801", "case-lore", "payoff", 5, 5),
    // `case-dense`: 16 nodes across 4 cycles of fact/note/decision/outcome
    ...Array.from({ length: 16 }, (_, idx) => {
      const types = ["fact", "note", "decision", "outcome"];
      const layers = [1, 2, 4, 5];
      return makeNode(`s-${idx}`, "case-dense", types[idx % 4], layers[idx % 4], idx);
    }),
    // Two `principle` territories, each with 3 `principle` nodes
    makeNode("prin-101", "prin-core", "principle", 5, 0),
    makeNode("prin-102", "prin-core", "principle", 5, 1),
    makeNode("prin-103", "prin-core", "principle", 5, 2),
    makeNode("prin-201", "prin-arch", "principle", 5, 0),
    makeNode("prin-202", "prin-arch", "principle", 5, 1),
    makeNode("prin-203", "prin-arch", "principle", 5, 2),
  ];
  const layoutTestEdges = [
    {
      source_id: "#f-101",
      target_id: "#n-301",
      branch_id: "main",
      polarity: "positive",
      relation: "causes",
      curve_2d: { p0: { x: 0, y: 0, z: 0 }, p1: { x: 0, y: 0, z: 0 }, p2: { x: 0, y: 0, z: 0 }, p3: { x: 0, y: 0, z: 0 } },
      curve_2_5d: { p0: { x: 0, y: 0, z: 0 }, p1: { x: 0, y: 0, z: 0 }, p2: { x: 0, y: 0, z: 0 }, p3: { x: 0, y: 0, z: 0 } },
      curve_3d: { p0: { x: 0, y: 0, z: 0 }, p1: { x: 0, y: 0, z: 0 }, p2: { x: 0, y: 0, z: 0 }, p3: { x: 0, y: 0, z: 0 } },
    },
    {
      source_id: "#n-301",
      target_id: "#d-401",
      branch_id: "main",
      polarity: "positive",
      relation: "causes",
      curve_2d: { p0: { x: 0, y: 0, z: 0 }, p1: { x: 0, y: 0, z: 0 }, p2: { x: 0, y: 0, z: 0 }, p3: { x: 0, y: 0, z: 0 } },
      curve_2_5d: { p0: { x: 0, y: 0, z: 0 }, p1: { x: 0, y: 0, z: 0 }, p2: { x: 0, y: 0, z: 0 }, p3: { x: 0, y: 0, z: 0 } },
      curve_3d: { p0: { x: 0, y: 0, z: 0 }, p1: { x: 0, y: 0, z: 0 }, p2: { x: 0, y: 0, z: 0 }, p3: { x: 0, y: 0, z: 0 } },
    },
    {
      source_id: "#d-401",
      target_id: "#o-501",
      branch_id: "main",
      polarity: "positive",
      relation: "causes",
      curve_2d: { p0: { x: 0, y: 0, z: 0 }, p1: { x: 0, y: 0, z: 0 }, p2: { x: 0, y: 0, z: 0 }, p3: { x: 0, y: 0, z: 0 } },
      curve_2_5d: { p0: { x: 0, y: 0, z: 0 }, p1: { x: 0, y: 0, z: 0 }, p2: { x: 0, y: 0, z: 0 }, p3: { x: 0, y: 0, z: 0 } },
      curve_3d: { p0: { x: 0, y: 0, z: 0 }, p1: { x: 0, y: 0, z: 0 }, p2: { x: 0, y: 0, z: 0 }, p3: { x: 0, y: 0, z: 0 } },
    },
  ];

  const allAlgos = ["dag_layered", "chronological", "radial_hub", "compact_matrix"] as const;
  for (const algo of allAlgos) {
    for (const mode of ["2d", "3d"] as const) {
      const res = computeProjectSpatialLayout({
        mode,
        algo,
        vaultFiles: layoutTestFiles,
        sceneNodes: layoutTestNodes,
        sceneEdges: layoutTestEdges,
        paddingPreset: "spacious",
        activeBranchId: "main",
        includeAllWhatIfBranches: false,
        territoryOffsetMap: new Map(),
        projectId: "test-proj",
      });

      const minGapX = mode === "3d" ? 230 : 265;
      const minGapY = mode === "3d" ? 140 : 108;

      // 1. Check zero intra-territory node overlap
      for (const vf of layoutTestFiles) {
        const nodesInVf = layoutTestNodes.filter((n) => n.case_id === vf.id);
        for (let i = 0; i < nodesInVf.length; i++) {
          for (let j = i + 1; j < nodesInVf.length; j++) {
            const kA = `${nodesInVf[i].node_id.replace(/^#/, "")}::main`;
            const kB = `${nodesInVf[j].node_id.replace(/^#/, "")}::main`;
            const pA = res.nodeOffsets.get(kA)!;
            const pB = res.nodeOffsets.get(kB)!;
            assert.ok(pA && pB, `Missing node offset in ${algo} (${mode})`);
            const sepX = Math.abs(pA.dx - pB.dx);
            const sepY = Math.abs(pA.dy - pB.dy);
            assert.ok(
              sepX >= minGapX || sepY >= minGapY,
              `Node overlap in ${algo} (${mode}) inside ${vf.id}: ${kA} (${pA.dx},${pA.dy}) vs ${kB} (${pB.dx},${pB.dy})`,
            );
          }
        }
      }

      // 2. Check zero inter-territory island AABB overlap
      const terrRects = layoutTestFiles.map((vf) => {
        const tInfo = res.territories.get(vf.id)!;
        const bnd = res.territoryBounds.get(vf.id)!;
        return {
          id: vf.id,
          minX: tInfo.originX + bnd.localMinX,
          minY: tInfo.originY + bnd.localMinY,
          maxX: tInfo.originX + bnd.localMaxX,
          maxY: tInfo.originY + bnd.localMaxY,
        };
      });
      for (let i = 0; i < terrRects.length; i++) {
        for (let j = i + 1; j < terrRects.length; j++) {
          const A = terrRects[i];
          const B = terrRects[j];
          const separated =
            A.maxX + 40 <= B.minX ||
            B.maxX + 40 <= A.minX ||
            A.maxY + 40 <= B.minY ||
            B.maxY + 40 <= A.minY;
          assert.ok(
            separated,
            `Territory overlap in ${algo} (${mode}): ${A.id} [${A.minX}..${A.maxX}, ${A.minY}..${A.maxY}] vs ${B.id} [${B.minX}..${B.maxX}, ${B.minY}..${B.maxY}]`,
          );
        }
      }
    }
  }

  // (h) Canvas Zoom, Position & Per-Project 4-Tier Node Spacing Persistence (`saveCanvasViewportStateToStorage`, `loadCanvasViewportStateFromStorage`, `restoreOrFitProjectCanvasViewport`, `setLayoutSpacingPreset`):
  //     - Remembers `panX`, `panY`, `zoom`, `cameraYaw`, `cameraPitch`, `viewMode`, `viewPreset`, `layoutAlgo`, and `layoutSpacing` independently per project
  applyPersistedCanvasViewportState({
    panX: -348.5,
    panY: 192.25,
    zoom: 1.42,
    cameraYaw: 0.18,
    cameraPitch: 0.64,
    viewMode: "3d",
    viewPreset: "3d_low",
    layoutAlgo: "radial_hub",
    layoutSpacing: "wide",
  });
  const savedProjA = saveCanvasViewportStateToStorage("proj-atlas-growth");
  assert.equal(savedProjA.panX, -348.5);
  assert.equal(savedProjA.panY, 192.25);
  assert.equal(savedProjA.zoom, 1.42);
  assert.equal(savedProjA.cameraYaw, 0.18);
  assert.equal(savedProjA.cameraPitch, 0.64);
  assert.equal(savedProjA.viewMode, "3d");
  assert.equal(savedProjA.viewPreset, "3d_low");
  assert.equal(savedProjA.layoutAlgo, "radial_hub");
  assert.equal(savedProjA.layoutSpacing, "wide");

  // Switch to another project with its own distinct zoom, pan, and `compact` spacing
  applyPersistedCanvasViewportState({
    panX: 210,
    panY: -85,
    zoom: 0.68,
    cameraYaw: -0.14,
    cameraPitch: 0.72,
    viewMode: "2d",
    viewPreset: "2d_workflow",
    layoutAlgo: "dag_layered",
    layoutSpacing: "compact",
  });
  saveCanvasViewportStateToStorage("proj-orion-lore");
  assert.equal(getCurrentSettledCanvasViewportState().zoom, 0.68);
  assert.equal(getCurrentSettledCanvasViewportState().panX, 210);
  assert.equal(getCurrentSettledCanvasViewportState().layoutSpacing, "compact");

  // Changing spacing via `setLayoutSpacingPreset` keeps current zoom/pan anchored (no jarring auto-fit)
  const spacingRes = setLayoutSpacingPreset("spacious", false);
  assert.equal(spacingRes.activePreset, "spacious");
  assert.equal(getCurrentSettledCanvasViewportState().zoom, 0.68);
  assert.equal(getCurrentSettledCanvasViewportState().panX, 210);
  assert.equal(getCurrentSettledCanvasViewportState().layoutSpacing, "spacious");
  // Restore `compact` for proj-orion-lore before switching
  setLayoutSpacingPreset("compact", false);
  saveCanvasViewportStateToStorage("proj-orion-lore");

  // Restoring `proj-atlas-growth` brings back its exact remembered zoom (142%), position, and `wide` spacing
  const restoredProjA = restoreOrFitProjectCanvasViewport("proj-atlas-growth");
  assert.equal(restoredProjA.panX, -348.5);
  assert.equal(restoredProjA.panY, 192.25);
  assert.equal(restoredProjA.zoom, 1.42);
  assert.equal(restoredProjA.viewPreset, "3d_low");
  assert.equal(restoredProjA.layoutAlgo, "radial_hub");
  assert.equal(restoredProjA.layoutSpacing, "wide");
  assert.equal(loadCanvasViewportStateFromStorage("proj-orion-lore")?.zoom, 0.68);
  assert.equal(loadCanvasViewportStateFromStorage("proj-orion-lore")?.layoutSpacing, "compact");
  // Brand-new unvisited project starts independently at `standard` spacing (never inheriting `wide`/`compact`)
  const freshProjC = restoreOrFitProjectCanvasViewport("proj-unvisited-spacing-check");
  assert.equal(freshProjC.layoutSpacing, "standard");

  // Verify 4-tier spacing presets (`compact < standard < spacious < wide`) monotonically widen
  // node spread in 2D, 2.5D, and 3D volumetric layouts (including Z spread) with zero 2D card overlap
  assert.deepEqual(LAYOUT_SPACING_PRESETS, ["compact", "standard", "spacious", "wide"]);
  const droplistSpacingMatches = Array.from(
    hudHtml.matchAll(/data-layout-spacing="([^"]+)"/g),
    (m) => m[1],
  );
  assert.deepEqual(droplistSpacingMatches, ["compact", "standard", "spacious", "wide"]);

  const measureSpan = (
    offsets: ReadonlyMap<string, { dx: number; dy: number; dz?: number }>,
  ) => {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const p of offsets.values()) {
      minX = Math.min(minX, p.dx);
      maxX = Math.max(maxX, p.dx);
      minY = Math.min(minY, p.dy);
      maxY = Math.max(maxY, p.dy);
      const z = p.dz ?? 0;
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
    return { spanX: maxX - minX, spanY: maxY - minY, spanZ: maxZ - minZ };
  };
  for (const modeCheck of ["2d", "3d"] as const) {
    const spans: Array<{ spanX: number; spanY: number; spanZ: number }> =
      LAYOUT_SPACING_PRESETS.map((preset) => {
      const res = computeProjectSpatialLayout({
        mode: modeCheck,
        algo: "dag_layered",
        vaultFiles: layoutTestFiles,
        sceneNodes: layoutTestNodes,
        sceneEdges: layoutTestEdges,
        paddingPreset: preset,
        projectId: `proj-spacing-check-${modeCheck}-${preset}`,
      });
      if (modeCheck === "2d") {
        // Zero 228x82 card overlap inside every territory even at `compact`
        for (const vf of layoutTestFiles) {
          const cards = layoutTestNodes
            .filter((n) => n.case_id === vf.id)
            .map((n) => res.nodeOffsets.get(`${n.node_id.replace(/^#/, "")}::${n.branch_id}`))
            .filter((p): p is { dx: number; dy: number; dz?: number } => Boolean(p));
          for (let i = 0; i < cards.length; i++) {
            for (let j = i + 1; j < cards.length; j++) {
              const overlapX = Math.abs(cards[i]!.dx - cards[j]!.dx) < 228;
              const overlapY = Math.abs(cards[i]!.dy - cards[j]!.dy) < 82;
              assert.equal(
                overlapX && overlapY,
                false,
                `2D ${preset} cards in ${vf.id} must never overlap`,
              );
            }
          }
        }
      }
      return measureSpan(res.nodeOffsets);
    });
    for (let i = 1; i < spans.length; i++) {
      assert.ok(
        spans[i]!.spanX > spans[i - 1]!.spanX,
        `${modeCheck} dag_layered spanX must strictly increase from ${LAYOUT_SPACING_PRESETS[i - 1]} to ${LAYOUT_SPACING_PRESETS[i]}`,
      );
      if (modeCheck === "3d") {
        assert.ok(
          spans[i]!.spanZ > spans[i - 1]!.spanZ,
          `3D spanZ must strictly increase from ${LAYOUT_SPACING_PRESETS[i - 1]} to ${LAYOUT_SPACING_PRESETS[i]}`,
        );
      }
    }
  }
  const volCompact = computeProjectSpatialLayout({
    mode: "3d",
    algo: "3d_force_galaxy",
    volumetric: true,
    vaultFiles: layoutTestFiles,
    sceneNodes: layoutTestNodes,
    sceneEdges: layoutTestEdges,
    paddingPreset: "compact",
    projectId: "proj-spacing-vol-compact",
  });
  const volWide = computeProjectSpatialLayout({
    mode: "3d",
    algo: "3d_force_galaxy",
    volumetric: true,
    vaultFiles: layoutTestFiles,
    sceneNodes: layoutTestNodes,
    sceneEdges: layoutTestEdges,
    paddingPreset: "wide",
    projectId: "proj-spacing-vol-wide",
  });
  const volCompactSpan = measureSpan(volCompact.nodeOffsets);
  const volWideSpan = measureSpan(volWide.nodeOffsets);
  assert.ok(volWideSpan.spanX > volCompactSpan.spanX * 1.4, "3D volumetric XY scales substantially from compact to wide");
  assert.ok(volWideSpan.spanZ > volCompactSpan.spanZ * 1.4, "3D volumetric Z scales substantially from compact to wide");

  // Multi-territory zero-overlap, isolated-node participation & monotonic intra-territory spacing audit
  // across 2D, 2.5D, and 3D volumetric × all 4 semantic layouts × all 4 spacing presets (with mixed
  // connected + isolated nodes, all-isolated territory, single-node territory, multiple principles, and what-if swimlane)
  const multiIsoFiles = [
    { id: "case-mixed", rel_path: "cases/case-mixed.md", title: "Mixed DAG + Isolated", kind: "case" as const, node_count: 8 },
    { id: "case-all-iso", rel_path: "cases/case-all-iso.md", title: "All Isolated Pool", kind: "case" as const, node_count: 6 },
    { id: "case-single-1", rel_path: "cases/case-single-1.md", title: "Single Node 1", kind: "case" as const, node_count: 1 },
    { id: "case-single-2", rel_path: "cases/case-single-2.md", title: "Single Node 2", kind: "case" as const, node_count: 1 },
    { id: "case-chain-2", rel_path: "cases/case-chain-2.md", title: "Second Case Chain", kind: "case" as const, node_count: 5 },
    { id: "princ-core", rel_path: "principles/princ-core.md", title: "Core Principles", kind: "principle" as const, node_count: 3 },
    { id: "princ-ops", rel_path: "principles/princ-ops.md", title: "Ops Principles", kind: "principle" as const, node_count: 2 },
  ];
  const multiIsoNodes = [
    makeNode("mi-1", "case-mixed", "fact", 1, 0),
    makeNode("mi-2", "case-mixed", "note", 2, 1),
    makeNode("mi-3", "case-mixed", "decision", 4, 2),
    makeNode("mi-4", "case-mixed", "outcome", 5, 3),
    makeNode("mi-iso-1", "case-mixed", "note", 2, 4),
    makeNode("mi-iso-2", "case-mixed", "idea", 2, 5),
    makeNode("mi-iso-3", "case-mixed", "fact", 1, 6),
    { ...makeNode("mi-wi-1", "case-mixed", "decision", 4, 7), branch_id: "what-if/alt" },
    makeNode("ai-1", "case-all-iso", "fact", 1, 0),
    makeNode("ai-2", "case-all-iso", "note", 2, 1),
    makeNode("ai-3", "case-all-iso", "option", 3, 2),
    makeNode("ai-4", "case-all-iso", "decision", 4, 3),
    makeNode("ai-5", "case-all-iso", "outcome", 5, 4),
    makeNode("ai-6", "case-all-iso", "goal", 6, 5),
    makeNode("sg-1", "case-single-1", "idea", 2, 0),
    makeNode("sg-2", "case-single-2", "fact", 1, 0),
    makeNode("c2-1", "case-chain-2", "fact", 1, 0),
    makeNode("c2-2", "case-chain-2", "note", 2, 1),
    makeNode("c2-3", "case-chain-2", "decision", 4, 2),
    makeNode("c2-4", "case-chain-2", "outcome", 5, 3),
    makeNode("c2-iso", "case-chain-2", "idea", 2, 4),
    { ...makeNode("pr-1", "princ-core", "principle", 6, 0), tier: "principle" as const },
    { ...makeNode("pr-2", "princ-core", "principle", 6, 1), tier: "principle" as const },
    // Verify `isPrincipleTierNode` parity when a principle-tier node's `case_id` (`principles_set`) differs from filename stem
    { ...makeNode("pr-3", "unmatched-princ-id", "principle", 6, 2), tier: "principle" as const, class: "principle" as const },
    { ...makeNode("pr-4", "princ-ops", "principle", 6, 0), tier: "principle" as const },
    { ...makeNode("pr-5", "princ-ops", "principle", 6, 1), tier: "principle" as const },
  ];
  const mkMultiEdge = (s: string, t: string, branch = "main") => ({
    source_id: `#${s}`,
    target_id: `#${t}`,
    branch_id: branch,
    polarity: "positive",
    relation: "causes",
    curve_2d: { p0: { x: 0, y: 0, z: 0 }, p1: { x: 0, y: 0, z: 0 }, p2: { x: 0, y: 0, z: 0 }, p3: { x: 0, y: 0, z: 0 } },
    curve_2_5d: { p0: { x: 0, y: 0, z: 0 }, p1: { x: 0, y: 0, z: 0 }, p2: { x: 0, y: 0, z: 0 }, p3: { x: 0, y: 0, z: 0 } },
    curve_3d: { p0: { x: 0, y: 0, z: 0 }, p1: { x: 0, y: 0, z: 0 }, p2: { x: 0, y: 0, z: 0 }, p3: { x: 0, y: 0, z: 0 } },
  });
  const multiIsoEdges = [
    mkMultiEdge("mi-1", "mi-2"),
    mkMultiEdge("mi-2", "mi-3"),
    mkMultiEdge("mi-3", "mi-4"),
    mkMultiEdge("mi-2", "mi-wi-1", "what-if/alt"),
    mkMultiEdge("c2-1", "c2-2"),
    mkMultiEdge("c2-2", "c2-3"),
    mkMultiEdge("c2-3", "c2-4"),
  ];
  for (const spaceCfg of [
    { label: "2d", mode: "2d" as const, volumetric: false },
    { label: "2.5d", mode: "3d" as const, volumetric: false },
    { label: "3d", mode: "3d" as const, volumetric: true },
  ]) {
    for (const algo of allAlgos) {
      const avgAllIsoNN: number[] = [];
      const avgMixedIsoNN: number[] = [];
      for (const preset of LAYOUT_SPACING_PRESETS) {
        const res = computeProjectSpatialLayout({
          mode: spaceCfg.mode,
          algo,
          volumetric: spaceCfg.volumetric,
          vaultFiles: multiIsoFiles,
          sceneNodes: multiIsoNodes,
          sceneEdges: multiIsoEdges,
          paddingPreset: preset,
          includeAllWhatIfBranches: true,
          projectId: `proj-multi-iso-${spaceCfg.label}-${algo}-${preset}`,
        });
        // 1. Every single node (including isolated & principle-class nodes) receives a canonical offset
        for (const n of multiIsoNodes) {
          const off = res.nodeOffsets.get(`${n.node_id.replace(/^#/, "")}::${n.branch_id}`);
          assert.ok(off, `Missing offset for ${n.node_id} in ${spaceCfg.label} ${algo} ${preset}`);
        }
        // 2. Zero canonical territory AABB overlaps across all 7 territories
        const terrBoxes = Array.from(res.territories.entries()).map(([tid, tinfo]) => {
          const b = res.territoryBounds.get(tid)!;
          return {
            tid,
            minX: tinfo.originX + b.localMinX,
            maxX: tinfo.originX + b.localMaxX,
            minY: tinfo.originY + b.localMinY,
            maxY: tinfo.originY + b.localMaxY,
          };
        });
        for (let i = 0; i < terrBoxes.length; i++) {
          for (let j = i + 1; j < terrBoxes.length; j++) {
            const a = terrBoxes[i]!;
            const b = terrBoxes[j]!;
            const ox = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
            const oy = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
            assert.equal(
              ox > 0 && oy > 0,
              false,
              `Territory overlap in ${spaceCfg.label} ${algo} ${preset}: ${a.tid} vs ${b.tid} (${ox}x${oy})`,
            );
          }
        }
        // 3. Measure intra-territory nearest-neighbor distance for all-isolated territory & isolated nodes in mixed territory
        const nnMean = (ids: string[], poolIds: string[]) => {
          let sum = 0;
          for (const id of ids) {
            const p = res.nodeOffsets.get(`${id}::main`)!;
            let best = Infinity;
            for (const qId of poolIds) {
              if (qId === id) continue;
              const q = res.nodeOffsets.get(`${qId}::main`)!;
              const d = spaceCfg.volumetric
                ? Math.hypot(p.dx - q.dx, p.dy - q.dy, (p.dz ?? 0) - (q.dz ?? 0))
                : Math.hypot(p.dx - q.dx, p.dy - q.dy);
              if (d < best) best = d;
            }
            sum += best;
          }
          return sum / ids.length;
        };
        const allIsoIds = ["ai-1", "ai-2", "ai-3", "ai-4", "ai-5", "ai-6"];
        const mixedPool = ["mi-1", "mi-2", "mi-3", "mi-4", "mi-iso-1", "mi-iso-2", "mi-iso-3"];
        avgAllIsoNN.push(nnMean(allIsoIds, allIsoIds));
        avgMixedIsoNN.push(nnMean(["mi-iso-1", "mi-iso-2", "mi-iso-3"], mixedPool));
      }
      for (let k = 1; k < LAYOUT_SPACING_PRESETS.length; k++) {
        assert.ok(
          avgAllIsoNN[k]! > avgAllIsoNN[k - 1]!,
          `All-isolated territory NN must strictly grow from ${LAYOUT_SPACING_PRESETS[k - 1]} to ${LAYOUT_SPACING_PRESETS[k]} in ${spaceCfg.label} ${algo} (${avgAllIsoNN[k - 1]!.toFixed(1)} -> ${avgAllIsoNN[k]!.toFixed(1)})`,
        );
        assert.ok(
          avgMixedIsoNN[k]! > avgMixedIsoNN[k - 1]!,
          `Mixed-territory isolated nodes NN must strictly grow from ${LAYOUT_SPACING_PRESETS[k - 1]} to ${LAYOUT_SPACING_PRESETS[k]} in ${spaceCfg.label} ${algo} (${avgMixedIsoNN[k - 1]!.toFixed(1)} -> ${avgMixedIsoNN[k]!.toFixed(1)})`,
        );
      }
    }
  }
  // Dense 40-node territory in `2d radial_hub compact` must still converge with zero 228x82 card overlaps
  const denseRadialFile = [
    { id: "dense-rad", rel_path: "cases/dense-rad.md", title: "Dense 40", kind: "case" as const, node_count: 40 },
  ];
  const denseRadialNodes = Array.from({ length: 40 }, (_, i) =>
    makeNode(`dr-${i + 1}`, "dense-rad", i % 2 === 0 ? "fact" : "decision", (i % 5) + 1, i),
  );
  const denseRadialEdges = Array.from({ length: 39 }, (_, i) =>
    mkMultiEdge(`dr-${i + 1}`, `dr-${i + 2}`),
  );
  const denseRadialRes = computeProjectSpatialLayout({
    mode: "2d",
    algo: "radial_hub",
    vaultFiles: denseRadialFile,
    sceneNodes: denseRadialNodes,
    sceneEdges: denseRadialEdges,
    paddingPreset: "compact",
    projectId: "proj-dense-radial-40",
  });
  const denseCoords = denseRadialNodes.map((n) => denseRadialRes.nodeOffsets.get(`${n.node_id.replace(/^#/, "")}::main`)!);
  for (let i = 0; i < denseCoords.length; i++) {
    for (let j = i + 1; j < denseCoords.length; j++) {
      assert.equal(
        Math.abs(denseCoords[i]!.dx - denseCoords[j]!.dx) < 228 &&
          Math.abs(denseCoords[i]!.dy - denseCoords[j]!.dy) < 82,
        false,
        `Dense 40-node 2D radial_hub compact must have zero card overlap (${i} vs ${j})`,
      );
    }
  }

  // (i) Orthogonal 3-Space Cycle (`cycleViewPresetOrMode`: 2D -> 2.5D -> 3D) & Compact Angle Presets:
  //     - Clicking the view trigger cycles cleanly across the 3 orthogonal spaces while remembering the user's
  //       preferred camera angle per space; all 8 camera presets remain accessible in `#view-mode-droplist-menu`.
  assert.deepEqual(VIEW_PRESET_CYCLE_ORDER, [
    "2d_workflow",
    "3d_iso",
    "3d_space_iso",
  ]);
  const droplistSpaceMatches = Array.from(
    hudHtml.matchAll(/data-view-space="([^"]+)"/g),
    (m) => m[1],
  );
  assert.deepEqual(droplistSpaceMatches, ["2d", "2.5d", "3d"]);
  const droplistPresetMatches = Array.from(
    hudHtml.matchAll(/data-view-preset="([^"]+)"/g),
    (m) => m[1],
  );
  assert.deepEqual(droplistPresetMatches, [
    "2d_workflow",
    "3d_iso",
    "3d_low",
    "3d_west",
    "3d_top",
    "3d_space_iso",
    "3d_space_horizon",
    "3d_space_zenith",
  ]);
  // Layout droplist exposes the 4 orthogonal semantic layouts (auto-elevating in 3D space)
  const droplistLayoutMatches = Array.from(
    hudHtml.matchAll(/data-layout-opt="([^"]+)"/g),
    (m) => m[1],
  );
  assert.deepEqual(droplistLayoutMatches, [
    "dag_layered",
    "chronological",
    "radial_hub",
    "compact_matrix",
  ]);

  applyViewPreset("3d_iso", false);
  applyViewPreset("3d_space_iso", false);
  applyViewPreset("2d_workflow", false);
  assert.equal(getCurrentSettledCanvasViewportState().viewPreset, "2d_workflow");
  assert.equal(isVolumetric3DSceneActive(), false);
  assert.equal(cycleViewPresetOrMode(), "3d_iso");
  assert.equal(isVolumetric3DSceneActive(), false);
  // Picking a custom 2.5D camera angle is remembered when cycling back to 2.5D
  applyViewPreset("3d_west", false);
  assert.equal(cycleViewPresetOrMode(), "3d_space_iso");
  assert.equal(isVolumetric3DViewPreset("3d_space_iso"), true);
  assert.equal(isVolumetric3DSceneActive(), true);
  applyViewPreset("3d_space_horizon", false);
  assert.equal(cycleViewPresetOrMode(), "2d_workflow");
  assert.equal(cycleViewPresetOrMode(), "3d_west");
  assert.equal(cycleViewPresetOrMode(), "3d_space_horizon");
  // Restore default presets before remaining assertions
  applyViewPreset("3d_space_iso", false);
  applyViewPreset("3d_iso", false);

  // (i.1) Strict View/Layout orthogonality: returning to 2.5D or 2D never gets stuck in volumetric 3D,
  //       and semantic layouts automatically elevate in 3D space without altering the active View Space.
  setSpatialLayoutAlgorithm("dag_layered", false);
  applyViewPreset("3d_space_iso", false);
  assert.equal(isVolumetric3DSceneActive(), true);
  assert.equal(wb.activeLayoutAlgo, "dag_layered");
  // Returning to 2.5D immediately disables volumetric 3D (restoring plinths)
  applyViewPreset("3d_iso", false);
  assert.equal(isVolumetric3DSceneActive(), false);
  assert.equal(wb.activeLayoutAlgo, "dag_layered");
  // Legacy volumetric algo ID passed via persisted state migrates cleanly to semantic algo + 3D space
  applyPersistedCanvasViewportState({
    viewMode: "3d",
    viewPreset: "3d_iso",
    layoutAlgo: "3d_force_galaxy",
  });
  assert.equal(wb.activeLayoutAlgo, "radial_hub");
  assert.equal(isVolumetric3DSceneActive(), true);
  setSpatialLayoutAlgorithm("dag_layered", false);
  // Leave viewport settled in 2D before (j) tests the 2D -> 3D dimension morph
  applyPersistedCanvasViewportState({
    viewMode: "2d",
    viewPreset: "2d_workflow",
    layoutAlgo: "dag_layered",
  });

  // (i.2) Volumetric 3D Solvers (`3d_stratified`, `3d_force_galaxy`, `3d_chronos_helix`, `3d_lattice`) & 3D Camera Math:
  const volumetricAlgos = [
    "3d_stratified",
    "3d_force_galaxy",
    "3d_chronos_helix",
    "3d_lattice",
  ] as const;
  for (const volAlgo of volumetricAlgos) {
    assert.equal(isVolumetric3DLayoutAlgo(volAlgo), true);
    const volRes = computeProjectSpatialLayout({
      mode: "3d",
      algo: volAlgo,
      vaultFiles: layoutTestFiles,
      sceneNodes: layoutTestNodes,
      sceneEdges: layoutTestEdges,
      paddingPreset: "spacious",
      activeBranchId: "main",
      includeAllWhatIfBranches: false,
      territoryOffsetMap: new Map(),
      projectId: "test-proj",
    });
    const zValues = new Set<number>();
    for (const vf of layoutTestFiles) {
      const tInfo = volRes.territories.get(vf.id)!;
      const nodesInVf = layoutTestNodes.filter((n) => n.case_id === vf.id);
      for (let i = 0; i < nodesInVf.length; i++) {
        const kA = `${nodesInVf[i].node_id.replace(/^#/, "")}::main`;
        const pA = volRes.nodeOffsets.get(kA)!;
        assert.ok(pA, `Missing node offset in volumetric ${volAlgo} for ${kA}`);
        const wzA = (tInfo.originZ ?? 0) + (pA.dz ?? 0);
        zValues.add(Math.round(wzA));
        for (let j = i + 1; j < nodesInVf.length; j++) {
          const kB = `${nodesInVf[j].node_id.replace(/^#/, "")}::main`;
          const pB = volRes.nodeOffsets.get(kB)!;
          const dist3d = Math.hypot(
            pA.dx - pB.dx,
            pA.dy - pB.dy,
            (pA.dz ?? 0) - (pB.dz ?? 0),
          );
          assert.ok(
            dist3d >= 120,
            `3D node collision in ${volAlgo} inside ${vf.id}: ${kA} vs ${kB} (dist3d=${dist3d})`,
          );
        }
      }
    }
    assert.ok(
      zValues.size >= 3,
      `Expected multi-layer vertical Z stratification in ${volAlgo}, got Z set: ${Array.from(zValues).join(",")}`,
    );
  }
  assert.ok(
    resolveNodeLayerAltitudeZ(makeNode("p-1", "principles-core", "principle", 5, 0)) >
      resolveNodeLayerAltitudeZ(makeNode("f-1", "case-pricing", "fact", 1, 0)),
  );
  const horizonRig = new KeystaveCameraRig3D({
    yaw: 0.42,
    pitch: -0.25,
    lookAtX: 0,
    lookAtY: 0,
    allowVolumetricPitch: true,
  });
  assert.ok(horizonRig.pitch < 0, "Volumetric camera rig must allow negative (upward) pitch");
  const unprojHorizon = horizonRig.unprojectPointToGround(120, -40, 0);
  assert.ok(Number.isFinite(unprojHorizon.wx) && Number.isFinite(unprojHorizon.wy));
  const vertDrag = horizonRig.unprojectScreenDeltaAt3DPoint(0, -48, 100, 200, 50, true);
  assert.equal(vertDrag.dWx, 0);
  assert.equal(vertDrag.dWy, 0);
  assert.ok(vertDrag.dWz > 20, `Expected upward Alt+Drag to increase wz, got ${vertDrag.dWz}`);
  const rayHit = computeRayAabbSlabInterval(
    [0, 0, 24],
    [1.2, 0.2, 0.0],
    [-40, -40, -10],
    [40, 40, 80],
  );
  assert.ok(rayHit.hit && rayHit.tEnd > rayHit.tStart, "Horizontal ray must hit 3D sculpture AABB");

  // (j) 2D <-> 3D morph (`stepViewDimensionTransition`): one time-symmetric `dimensionPhase`
  //     (0 = 2D blueprint, 1 = settled 3D diorama) drives both directions
  const trStart2dTo3d = getCurrentViewDimensionTransitionState();
  assert.equal(trStart2dTo3d.toMode, "2d");
  applyViewPreset("3d_iso", false);
  let trState = getCurrentViewDimensionTransitionState();
  assert.equal(trState.fromMode, "2d");
  assert.equal(trState.toMode, "3d");
  assert.equal(trState.isTransitioning, true);
  assert.equal(trState.progress, 0);
  assert.equal(trState.dimensionPhase, 0);
  assert.equal(trState.sandboxAlpha, 0);
  assert.equal(trState.sandboxMorph, 0);

  // Cards dissolve into sculptures first (phase 0..0.3); the tilt and node glide run over phase 0.12..1
  const trDissolved = evaluateViewDimensionTransitionMetrics("2d", "3d", 0.3);
  assert.equal(trDissolved.sandboxAlpha, 1);
  assert.ok(trDissolved.sandboxMorph > 0 && trDissolved.sandboxMorph < 0.1);
  const trMid2dTo3d = evaluateViewDimensionTransitionMetrics("2d", "3d", 0.5);
  assert.equal(trMid2dTo3d.isTransitioning, true);
  assert.ok(Math.abs(trMid2dTo3d.fromAlpha + trMid2dTo3d.toAlpha - 1.0) < 1e-6);
  assert.ok(trMid2dTo3d.sandboxMorph > 0.2 && trMid2dTo3d.sandboxMorph < 0.6);

  // 3D -> 2D plays the same frames backwards: equal phase, equal sandbox alpha and morph
  const trMid3dTo2d = evaluateViewDimensionTransitionMetrics("3d", "2d", 0.5);
  assert.equal(trMid3dTo2d.dimensionPhase, 0.5);
  assert.equal(trMid3dTo2d.sandboxMorph, trMid2dTo3d.sandboxMorph);
  assert.equal(trMid3dTo2d.toAlpha, 1 - trMid3dTo2d.sandboxAlpha);

  // Mid-flight reversal at progress 0.4 mirrors to 0.6 and keeps the phase on screen (no snap)
  const trBeforeReversal = evaluateViewDimensionTransitionMetrics("2d", "3d", 0.4);
  const trReversed = stepViewDimensionTransition(trBeforeReversal, "2d", 0);
  assert.equal(trReversed.fromMode, "3d");
  assert.equal(trReversed.toMode, "2d");
  assert.ok(Math.abs(trReversed.progress - 0.6) < 1e-6);
  assert.ok(Math.abs(trReversed.dimensionPhase - trBeforeReversal.dimensionPhase) < 1e-9);
  assert.ok(Math.abs(trReversed.sandboxMorph - trBeforeReversal.sandboxMorph) < 1e-9);

  // Stepping to completion settles exactly on the 3D end state
  const trSettled = stepViewDimensionTransition(trMid2dTo3d, "3d", VIEW_DIMENSION_TRANSITION_SEC);
  assert.equal(trSettled.isTransitioning, false);
  assert.equal(trSettled.progress, 1.0);
  assert.equal(trSettled.sandboxMorph, 1.0);
  assert.equal(trSettled.toAlpha, 1.0);

  // (k) Bi-Directional Crossing Minimization & 2D Obstacle-Avoiding Bezier Spline (`computeObstacleAware2DSpline`):
  //     1) Bi-directional barycenter + transpose untangles crossed edges (`#f-top -> #h-top` & `#f-bot -> #h-bot` when `#h-bot` is listed before `#h-top`)
  const crossedNodes = [
    makeNode("f-top", "case-pricing", "fact", 1, 0),
    makeNode("f-bot", "case-pricing", "fact", 1, 1),
    makeNode("h-bot", "case-pricing", "hypothesis", 2, 2),
    makeNode("h-top", "case-pricing", "hypothesis", 2, 3),
  ];
  const crossedEdges = [
    {
      source_id: "#f-top",
      target_id: "#h-top",
      branch_id: "main",
      polarity: "positive",
      relation: "causes",
      curve_2d: { p0: { x: 0, y: 0, z: 0 }, p1: { x: 0, y: 0, z: 0 }, p2: { x: 0, y: 0, z: 0 }, p3: { x: 0, y: 0, z: 0 } },
      curve_2_5d: { p0: { x: 0, y: 0, z: 0 }, p1: { x: 0, y: 0, z: 0 }, p2: { x: 0, y: 0, z: 0 }, p3: { x: 0, y: 0, z: 0 } },
      curve_3d: { p0: { x: 0, y: 0, z: 0 }, p1: { x: 0, y: 0, z: 0 }, p2: { x: 0, y: 0, z: 0 }, p3: { x: 0, y: 0, z: 0 } },
    },
    {
      source_id: "#f-bot",
      target_id: "#h-bot",
      branch_id: "main",
      polarity: "positive",
      relation: "causes",
      curve_2d: { p0: { x: 0, y: 0, z: 0 }, p1: { x: 0, y: 0, z: 0 }, p2: { x: 0, y: 0, z: 0 }, p3: { x: 0, y: 0, z: 0 } },
      curve_2_5d: { p0: { x: 0, y: 0, z: 0 }, p1: { x: 0, y: 0, z: 0 }, p2: { x: 0, y: 0, z: 0 }, p3: { x: 0, y: 0, z: 0 } },
      curve_3d: { p0: { x: 0, y: 0, z: 0 }, p1: { x: 0, y: 0, z: 0 }, p2: { x: 0, y: 0, z: 0 }, p3: { x: 0, y: 0, z: 0 } },
    },
  ];
  const untangledLayout = computeProjectSpatialLayout({
    mode: "2d",
    algo: "dag_layered",
    vaultFiles: [layoutTestFiles[0]],
    sceneNodes: crossedNodes,
    sceneEdges: crossedEdges,
  });
  const posFTop = untangledLayout.nodeOffsets.get("f-top::main")!;
  const posFBot = untangledLayout.nodeOffsets.get("f-bot::main")!;
  const posHTop = untangledLayout.nodeOffsets.get("h-top::main")!;
  const posHBot = untangledLayout.nodeOffsets.get("h-bot::main")!;
  // Both edges must be parallel in Y (same sign of dy ordering), never crossing!
  assert.ok(
    (posFTop.dy - posFBot.dy) * (posHTop.dy - posHBot.dy) > 0,
    "Bi-directional barycenter & transpose eliminates X-crossing between columns",
  );

  //     2) Skip-column horizontal edge with an intermediate 2D card `mid-card` directly on the straight path:
  //        `computeObstacleAware2DSpline` arches around `mid-card` so it never passes behind the card!
  const cardA = { id: "card-a", x: 38, y: 100, w: 228, h: 82 };
  const cardMid = { id: "card-mid", x: 324, y: 100, w: 228, h: 82 };
  const cardC = { id: "card-c", x: 610, y: 100, w: 228, h: 82 };
  const sxSkip = cardA.x + cardA.w;
  const sySkip = cardA.y + cardA.h * 0.5;
  const txSkip = cardC.x;
  const tySkip = cardC.y + cardC.h * 0.5;

  // Verify that a naive flat spline WOULD slice straight through `cardMid`
  assert.equal(
    doesCubicBezierIntersectCardBox2D(
      {
        sx: sxSkip,
        sy: sySkip,
        c1x: sxSkip + 120,
        c1y: sySkip,
        c2x: txSkip - 120,
        c2y: tySkip,
        tx: txSkip,
        ty: tySkip,
      },
      cardMid,
      false,
    ),
    true,
  );

  // Verify that `computeObstacleAware2DSpline` deflects around `cardMid` with zero card intersection
  const deflectedSkip = computeObstacleAware2DSpline({
    sourceId: "card-a",
    targetId: "card-c",
    sx: sxSkip,
    sy: sySkip,
    tx: txSkip,
    ty: tySkip,
    algo: "dag_layered",
    obstacles: [cardA, cardMid, cardC],
  });
  assert.equal(
    doesCubicBezierIntersectCardBox2D(
      { sx: sxSkip, sy: sySkip, ...deflectedSkip, tx: txSkip, ty: tySkip },
      cardMid,
      false,
    ),
    false,
    "Deflected skip-column spline must not pass behind intermediate cardMid",
  );

  //     3) Same-column vertical edge (`cardTop -> cardBottom` at identical X) routes through the inter-row corridor
  //        without slicing through `cardTop` or `cardBottom`
  const cardTop = { id: "card-top", x: 100, y: 60, w: 228, h: 82 };
  const cardBottom = { id: "card-bottom", x: 100, y: 182, w: 228, h: 82 };
  const sxVert = cardTop.x + cardTop.w;
  const syVert = cardTop.y + cardTop.h * 0.5;
  const txVert = cardBottom.x;
  const tyVert = cardBottom.y + cardBottom.h * 0.5;
  const vertSpline = computeObstacleAware2DSpline({
    sourceId: "card-top",
    targetId: "card-bottom",
    sx: sxVert,
    sy: syVert,
    tx: txVert,
    ty: tyVert,
    algo: "dag_layered",
    obstacles: [cardTop, cardBottom],
  });
  assert.ok(vertSpline.c1x > sxVert, "Output tangent must exit right of outPort, never folding back");
  assert.ok(vertSpline.c2x < txVert, "Input tangent must enter left of inPort, never folding back");
  assert.equal(
    doesCubicBezierIntersectCardBox2D(
      { sx: sxVert, sy: syVert, ...vertSpline, tx: txVert, ty: tyVert },
      cardTop,
      true,
    ),
    false,
    "Same-column spline must not slice through source cardTop",
  );
  assert.equal(
    doesCubicBezierIntersectCardBox2D(
      { sx: sxVert, sy: syVert, ...vertSpline, tx: txVert, ty: tyVert },
      cardBottom,
      true,
    ),
    false,
    "Same-column spline must not slice through target cardBottom",
  );

  //     4) Backward right-to-left edge on the same row (`cardRight -> cardLeft`) arches around the outer corridor
  const cardRight = { id: "card-right", x: 386, y: 100, w: 228, h: 82 };
  const cardLeft = { id: "card-left", x: 100, y: 100, w: 228, h: 82 };
  const sxBack = cardRight.x + cardRight.w;
  const syBack = cardRight.y + cardRight.h * 0.5;
  const txBack = cardLeft.x;
  const tyBack = cardLeft.y + cardLeft.h * 0.5;
  const backSpline = computeObstacleAware2DSpline({
    sourceId: "card-right",
    targetId: "card-left",
    sx: sxBack,
    sy: syBack,
    tx: txBack,
    ty: tyBack,
    algo: "dag_layered",
    obstacles: [cardRight, cardLeft],
  });
  assert.equal(
    doesCubicBezierIntersectCardBox2D(
      { sx: sxBack, sy: syBack, ...backSpline, tx: txBack, ty: tyBack },
      cardRight,
      true,
    ),
    false,
    "Backward spline must arch around source cardRight without slicing through it",
  );
  assert.equal(
    doesCubicBezierIntersectCardBox2D(
      { sx: sxBack, sy: syBack, ...backSpline, tx: txBack, ty: tyBack },
      cardLeft,
      true,
    ),
    false,
    "Backward spline must arch around target cardLeft without slicing through it",
  );

  // (l) HUB / TIME / GRID 2D & 3D Layout, Canonical Port Routing & 3D Elevated Arch Spline:
  //     1) Left-Input / Right-Output 2D port terminals for forward edges (`resolveAdaptive2DEdgePorts`):
  //        - Preserves `sourceSide: "right"` and `targetSide: "left"` across all 4 layout algorithms so port endpoints never jump when switching layouts
  //          (backward and same-column edges use top / bottom ports: canvasEdgeRouting.test.ts)
  const hubBox = { id: "hub", x: 400, y: 260, w: 228, h: 82 };
  const satLeft = { id: "sat-left", x: 80, y: 260, w: 228, h: 82 };
  const satRight = { id: "sat-right", x: 740, y: 260, w: 228, h: 82 };

  for (const algo of allAlgos) {
    const portToRight = resolveAdaptive2DEdgePorts(hubBox, satRight, algo);
    assert.equal(portToRight.sourceSide, "right");
    assert.equal(portToRight.targetSide, "left");
    assert.equal(portToRight.sx, hubBox.x + hubBox.w);
    assert.equal(portToRight.tx, satRight.x);

    const portFromLeft = resolveAdaptive2DEdgePorts(satLeft, hubBox, algo);
    assert.equal(portFromLeft.sourceSide, "right");
    assert.equal(portFromLeft.targetSide, "left");
    assert.equal(portFromLeft.sx, satLeft.x + satLeft.w);
    assert.equal(portFromLeft.tx, hubBox.x);
  }

  //     2) A row-wrap connection (target below and to the left) leaves the source's bottom and enters the
  //        target's top without intersecting either endpoint card
  const row0RightCard = { id: "r0-right", x: 606, y: 58, w: 228, h: 82 };
  const row1LeftCard = { id: "r1-left", x: 38, y: 196, w: 228, h: 82 };
  const rowWrapPorts = resolveAdaptive2DEdgePorts(row0RightCard, row1LeftCard, "compact_matrix");
  const rowWrapSpline = computeObstacleAware2DSpline({
    sourceId: "r0-right",
    targetId: "r1-left",
    sx: rowWrapPorts.sx,
    sy: rowWrapPorts.sy,
    tx: rowWrapPorts.tx,
    ty: rowWrapPorts.ty,
    algo: "compact_matrix",
    sourceSide: rowWrapPorts.sourceSide,
    targetSide: rowWrapPorts.targetSide,
    portBlend: rowWrapPorts,
    obstacles: [row0RightCard, row1LeftCard],
  });
  assert.deepEqual([rowWrapPorts.sourceSide, rowWrapPorts.targetSide], ["bottom", "top"]);
  assert.equal(
    doesCubicBezierIntersectCardBox2D(
      {
        sx: rowWrapPorts.sx,
        sy: rowWrapPorts.sy,
        ...rowWrapSpline,
        tx: rowWrapPorts.tx,
        ty: rowWrapPorts.ty,
      },
      row0RightCard,
      true,
    ),
    false,
    "Row-wrap corridor S-curve must not slice through source row0RightCard",
  );
  assert.equal(
    doesCubicBezierIntersectCardBox2D(
      {
        sx: rowWrapPorts.sx,
        sy: rowWrapPorts.sy,
        ...rowWrapSpline,
        tx: rowWrapPorts.tx,
        ty: rowWrapPorts.ty,
      },
      row1LeftCard,
      true,
    ),
    false,
    "Row-wrap corridor S-curve must not slice through target row1LeftCard",
  );

  //     3) `chronological` (`TIME`) Left -> Right Chronological Time Columns:
  //        Time windows advance strictly Left -> Right (`dx(t-0) <= dx(t-3) <= dx(t-7)`) without reversing odd rows backwards
  const timeStreamNodes = Array.from({ length: 8 }, (_, idx) =>
    makeNode(`t-${idx}`, "case-pricing", idx % 2 === 0 ? "fact" : "decision", (idx % 4) + 1, idx),
  );
  const timeLayout2d = computeProjectSpatialLayout({
    mode: "2d",
    algo: "chronological",
    vaultFiles: [layoutTestFiles[0]],
    sceneNodes: timeStreamNodes,
    sceneEdges: [],
  });
  const pT0 = timeLayout2d.nodeOffsets.get("t-0::main")!;
  const pT3 = timeLayout2d.nodeOffsets.get("t-3::main")!;
  const pT7 = timeLayout2d.nodeOffsets.get("t-7::main")!;
  assert.ok(pT3.dx >= pT0.dx, "Chronological time columns advance Left -> Right from early to mid events");
  assert.ok(pT7.dx > pT3.dx, "Chronological time columns advance Left -> Right from mid to latest events");

  //     4) `radial_hub` (`HUB`) Polarized Causal Hub-and-Spoke:
  //        Upstream causes (`sat-in-* -> hub-center`) sit on the Left Arc (`dx < pHub.dx`) and downstream effects (`hub-center -> sat-out-*`) sit on the Right Arc (`dx > pHub.dx`)
  const hub5Nodes = [
    makeNode("hub-center", "case-pricing", "decision", 3, 0),
    makeNode("sat-in-1", "case-pricing", "fact", 1, 1),
    makeNode("sat-in-2", "case-pricing", "fact", 1, 2),
    makeNode("sat-out-1", "case-pricing", "decision", 4, 3),
    makeNode("sat-out-2", "case-pricing", "outcome", 5, 4),
  ];
  const hub5Edges = [
    {
      source_id: "#sat-in-1",
      target_id: "#hub-center",
      branch_id: "main",
      polarity: "positive",
      relation: "causes",
      curve_2d: { p0: { x: 0, y: 0, z: 0 }, p1: { x: 0, y: 0, z: 0 }, p2: { x: 0, y: 0, z: 0 }, p3: { x: 0, y: 0, z: 0 } },
      curve_2_5d: { p0: { x: 0, y: 0, z: 0 }, p1: { x: 0, y: 0, z: 0 }, p2: { x: 0, y: 0, z: 0 }, p3: { x: 0, y: 0, z: 0 } },
      curve_3d: { p0: { x: 0, y: 0, z: 0 }, p1: { x: 0, y: 0, z: 0 }, p2: { x: 0, y: 0, z: 0 }, p3: { x: 0, y: 0, z: 0 } },
    },
    {
      source_id: "#sat-in-2",
      target_id: "#hub-center",
      branch_id: "main",
      polarity: "positive",
      relation: "supports",
      curve_2d: { p0: { x: 0, y: 0, z: 0 }, p1: { x: 0, y: 0, z: 0 }, p2: { x: 0, y: 0, z: 0 }, p3: { x: 0, y: 0, z: 0 } },
      curve_2_5d: { p0: { x: 0, y: 0, z: 0 }, p1: { x: 0, y: 0, z: 0 }, p2: { x: 0, y: 0, z: 0 }, p3: { x: 0, y: 0, z: 0 } },
      curve_3d: { p0: { x: 0, y: 0, z: 0 }, p1: { x: 0, y: 0, z: 0 }, p2: { x: 0, y: 0, z: 0 }, p3: { x: 0, y: 0, z: 0 } },
    },
    {
      source_id: "#hub-center",
      target_id: "#sat-out-1",
      branch_id: "main",
      polarity: "positive",
      relation: "causes",
      curve_2d: { p0: { x: 0, y: 0, z: 0 }, p1: { x: 0, y: 0, z: 0 }, p2: { x: 0, y: 0, z: 0 }, p3: { x: 0, y: 0, z: 0 } },
      curve_2_5d: { p0: { x: 0, y: 0, z: 0 }, p1: { x: 0, y: 0, z: 0 }, p2: { x: 0, y: 0, z: 0 }, p3: { x: 0, y: 0, z: 0 } },
      curve_3d: { p0: { x: 0, y: 0, z: 0 }, p1: { x: 0, y: 0, z: 0 }, p2: { x: 0, y: 0, z: 0 }, p3: { x: 0, y: 0, z: 0 } },
    },
    {
      source_id: "#hub-center",
      target_id: "#sat-out-2",
      branch_id: "main",
      polarity: "positive",
      relation: "causes",
      curve_2d: { p0: { x: 0, y: 0, z: 0 }, p1: { x: 0, y: 0, z: 0 }, p2: { x: 0, y: 0, z: 0 }, p3: { x: 0, y: 0, z: 0 } },
      curve_2_5d: { p0: { x: 0, y: 0, z: 0 }, p1: { x: 0, y: 0, z: 0 }, p2: { x: 0, y: 0, z: 0 }, p3: { x: 0, y: 0, z: 0 } },
      curve_3d: { p0: { x: 0, y: 0, z: 0 }, p1: { x: 0, y: 0, z: 0 }, p2: { x: 0, y: 0, z: 0 }, p3: { x: 0, y: 0, z: 0 } },
    },
  ];
  const hubLayout2d = computeProjectSpatialLayout({
    mode: "2d",
    algo: "radial_hub",
    vaultFiles: [layoutTestFiles[0]],
    sceneNodes: hub5Nodes,
    sceneEdges: hub5Edges,
  });
  const pHub = hubLayout2d.nodeOffsets.get("hub-center::main")!;
  const pIn1 = hubLayout2d.nodeOffsets.get("sat-in-1::main")!;
  const pIn2 = hubLayout2d.nodeOffsets.get("sat-in-2::main")!;
  const pOut1 = hubLayout2d.nodeOffsets.get("sat-out-1::main")!;
  const pOut2 = hubLayout2d.nodeOffsets.get("sat-out-2::main")!;
  assert.ok(pIn1.dx < pHub.dx && pIn2.dx < pHub.dx, "Upstream causes sit on the Left Arc of the hub");
  assert.ok(pOut1.dx > pHub.dx && pOut2.dx > pHub.dx, "Downstream effects sit on the Right Arc of the hub");

  //     5) `compute3DElevatedArchSpline` always lifts upward in screen Y across all 4 layouts (including `radial_hub`)
  //        and vaults higher (`archLiftZ`) when an intermediate 3D sculpture lies on the ground chord
  const rigArch3d = new KeystaveCameraRig3D({
    yaw: -0.14,
    pitch: 0.72,
    lookAtX: 480,
    lookAtY: 320,
    orthoBlend: 0.42,
  });
  for (const algo of allAlgos) {
    const clearArch = compute3DElevatedArchSpline({
      sourceId: "n-a",
      targetId: "n-b",
      sWx: 200,
      sWy: 300,
      sWz: 0,
      tWx: 760,
      tWy: 300,
      tWz: 0,
      algo,
      projectPoint: (wx, wy, wz) => rigArch3d.projectPoint(wx, wy, wz),
    });
    const chordY1 = clearArch.startY + (clearArch.endY - clearArch.startY) * 0.33;
    const chordY2 = clearArch.startY + (clearArch.endY - clearArch.startY) * 0.67;
    assert.ok(
      clearArch.c1y < chordY1 && clearArch.c2y < chordY2,
      `3D arch in ${algo} must always lift upward in screen Y (never dipping into the floor slab)`,
    );
  }
  const unobstructedArch3d = compute3DElevatedArchSpline({
    sourceId: "n-a",
    targetId: "n-b",
    sWx: 200,
    sWy: 300,
    sWz: 0,
    tWx: 760,
    tWy: 300,
    tWz: 0,
    algo: "radial_hub",
    obstacles3d: [],
    projectPoint: (wx, wy, wz) => rigArch3d.projectPoint(wx, wy, wz),
  });
  const obstructedArch3d = compute3DElevatedArchSpline({
    sourceId: "n-a",
    targetId: "n-b",
    sWx: 200,
    sWy: 300,
    sWz: 0,
    tWx: 760,
    tWy: 300,
    tWz: 0,
    algo: "radial_hub",
    obstacles3d: [{ id: "n-mid", wx: 480, wy: 300, wz: 14, scale3d: 1.25 }],
    projectPoint: (wx, wy, wz) => rigArch3d.projectPoint(wx, wy, wz),
  });
  assert.ok(
    obstructedArch3d.archLiftZ > unobstructedArch3d.archLiftZ + 15,
    "Intermediate 3D sculpture on chord boosts 3D arch elevation to vault cleanly over the sculpture crown",
  );

  //     5b) On the tabletop an arch never rises above `ARCH_LIFT_MAX_Z`, however long, cross-document or
  //         obstructed it is, while a volumetric span (a node lifted off the floor) keeps the clearance it needs
  const { ARCH_LIFT_MAX_Z, solve3DElevatedArchTarget } = await import("./workbench/canvas/edgeSplines.ts");
  const longCrossDoc = solve3DElevatedArchTarget({
    sourceId: "n-a",
    targetId: "n-b",
    sWx: 0,
    sWy: 0,
    sWz: 0,
    tWx: 1400,
    tWy: 0,
    tWz: 0,
    algo: "dag_layered",
    isCrossDoc: true,
    backboneWeight: 1,
    obstacles3d: [{ id: "n-mid", wx: 700, wy: 0, wz: 14, scale3d: 1.35 }],
  });
  assert.ok(longCrossDoc.archLiftZ <= ARCH_LIFT_MAX_Z, `tabletop arch lift ${longCrossDoc.archLiftZ}`);
  const shortLocal = solve3DElevatedArchTarget({
    sourceId: "n-a",
    targetId: "n-b",
    sWx: 0,
    sWy: 0,
    sWz: 0,
    tWx: 160,
    tWy: 0,
    tWz: 0,
    algo: "dag_layered",
  });
  assert.ok(shortLocal.archLiftZ >= 24 && shortLocal.archLiftZ < longCrossDoc.archLiftZ, "short arches stay low");
  const towerSpan = solve3DElevatedArchTarget({
    sourceId: "n-a",
    targetId: "n-b",
    sWx: 0,
    sWy: 0,
    sWz: 0,
    tWx: 900,
    tWy: 0,
    tWz: 300,
    algo: "3d_stratified",
    obstacles3d: [{ id: "n-high", wx: 450, wy: 0, wz: 150, scale3d: 1.2 }],
  });
  assert.ok(towerSpan.archLiftZ > ARCH_LIFT_MAX_Z, "a volumetric span still vaults over a sculpture near its chord");

  //     6) Continuous 2D & 3D Edge Spline Transitions during Drag & Layout Changes (Zero 1-Frame Flashing / Flipping):
  //        (i) 2D base spline continuity across `dx = 24` and `|dy| = 72`: moving target by 1px never jumps control points by > 6px
  for (let dxSweep = -12; dxSweep <= 64; dxSweep += 1) {
    const cur = computeObstacleAware2DSpline({
      sourceId: "s",
      targetId: "t",
      sx: 200,
      sy: 200,
      tx: 200 + dxSweep,
      ty: 215,
      algo: "dag_layered",
      obstacles: [],
    });
    const next = computeObstacleAware2DSpline({
      sourceId: "s",
      targetId: "t",
      sx: 200,
      sy: 200,
      tx: 200 + dxSweep + 1,
      ty: 215,
      algo: "dag_layered",
      obstacles: [],
    });
    const maxStep = Math.max(
      Math.hypot(next.c1x - cur.c1x, next.c1y - cur.c1y),
      Math.hypot(next.c2x - cur.c2x, next.c2y - cur.c2y),
    );
    assert.ok(
      maxStep < 6.0,
      `2D base spline must transition smoothly across dx=${dxSweep}..${dxSweep + 1} (got step=${maxStep})`,
    );
  }
  for (let dySweep = 32; dySweep <= 102; dySweep += 1) {
    const cur = computeObstacleAware2DSpline({
      sourceId: "s",
      targetId: "t",
      sx: 200,
      sy: 200,
      tx: 160,
      ty: 200 + dySweep,
      algo: "compact_matrix",
      obstacles: [],
    });
    const next = computeObstacleAware2DSpline({
      sourceId: "s",
      targetId: "t",
      sx: 200,
      sy: 200,
      tx: 160,
      ty: 200 + dySweep + 1,
      algo: "compact_matrix",
      obstacles: [],
    });
    const maxStep = Math.max(
      Math.hypot(next.c1x - cur.c1x, next.c1y - cur.c1y),
      Math.hypot(next.c2x - cur.c2x, next.c2y - cur.c2y),
    );
    assert.ok(
      maxStep < 7.5,
      `2D step-back spline must blend smoothly across dy=${dySweep}..${dySweep + 1} (got step=${maxStep})`,
    );
  }

  //        (ii) 2D obstacle-avoidance hysteresis (`prevOffsets`) prevents top-arch <-> bottom-arch flipping when a card crosses the chord centerline,
  //             and `stepEdgeSplineOffsets2D` keeps rigid translations 100% lag-free while rate-limiting sudden arch deflections
  const initArch = computeObstacleAware2DSpline({
    sourceId: "card-a",
    targetId: "card-c",
    sx: sxSkip,
    sy: sySkip,
    tx: txSkip,
    ty: tySkip,
    algo: "dag_layered",
    obstacles: [cardA, { ...cardMid, y: 102 }, cardC],
  });
  let state2d = stepEdgeSplineOffsets2D(
    undefined,
    { sx: sxSkip, sy: sySkip, tx: txSkip, ty: tySkip },
    initArch,
    1 / 60,
  );
  const initialArchSign = Math.sign(state2d.dC1y);
  assert.notEqual(initialArchSign, 0, "Obstacle spline establishes a clear arch direction");

  // Nudge obstacle card across the chord centerline (`y = 98` vs `y = 102`) — hysteresis must keep the arch on the same side!
  const nudgedArch = computeObstacleAware2DSpline({
    sourceId: "card-a",
    targetId: "card-c",
    sx: sxSkip,
    sy: sySkip,
    tx: txSkip,
    ty: tySkip,
    algo: "dag_layered",
    obstacles: [cardA, { ...cardMid, y: 98 }, cardC],
    prevOffsets: state2d,
  });
  assert.equal(
    Math.sign(nudgedArch.c1y - sySkip),
    initialArchSign,
    "Hysteresis (`prevOffsets`) prevents 2D obstacle arch from flipping between top and bottom on centerline nudge",
  );

  // Rigid translation of endpoints + obstacles (e.g. territory or swimlane drag) has 0.00px lag on control points
  const rigidDx = 85;
  const rigidDy = -45;
  const rigidStepped = stepEdgeSplineOffsets2D(
    state2d,
    {
      sx: sxSkip + rigidDx,
      sy: sySkip + rigidDy,
      tx: txSkip + rigidDx,
      ty: tySkip + rigidDy,
    },
    {
      c1x: state2d.c1x + rigidDx,
      c1y: state2d.c1y + rigidDy,
      c2x: state2d.c2x + rigidDx,
      c2y: state2d.c2y + rigidDy,
    },
    1 / 60,
  );
  assert.ok(
    Math.abs(rigidStepped.c1x - (state2d.c1x + rigidDx)) < 1e-6 &&
      Math.abs(rigidStepped.c1y - (state2d.c1y + rigidDy)) < 1e-6,
    "Endpoint-relative offset cache moves rigidly with dragged cards at 0.00px lag",
  );

  // Sudden large target deflection (`+140px`) is smoothly rate-limited per 60fps frame (`<= 9px/frame`)
  const suddenDeflectStep = stepEdgeSplineOffsets2D(
    { dC1x: 100, dC1y: 0, dC2x: -100, dC2y: 0 },
    { sx: sxSkip, sy: sySkip, tx: txSkip, ty: tySkip },
    { c1x: sxSkip + 100, c1y: sySkip - 140, c2x: txSkip - 100, c2y: tySkip - 140 },
    1 / 60,
  );
  assert.ok(
    Math.abs(suddenDeflectStep.dC1y) > 4 && Math.abs(suddenDeflectStep.dC1y) < 9.5,
    `Sudden 140px deflection is smoothly damped on frame 1 (got dC1y=${suddenDeflectStep.dC1y})`,
  );

  //        (iii) 3D elevated arch spline has C1-continuous obstacle entry (`tProj`, `perpDist`) and smooth centerline crossing (`signedSide = 0`)
  let prevArchSample = compute3DElevatedArchSpline({
    sourceId: "n-a",
    targetId: "n-b",
    sWx: 200,
    sWy: 300,
    sWz: 0,
    tWx: 760,
    tWy: 300,
    tWz: 0,
    algo: "dag_layered",
    obstacles3d: [{ id: "n-mid", wx: 480, wy: 200, wz: 10, scale3d: 1.0 }],
    projectPoint: (wx, wy, wz) => rigArch3d.projectPoint(wx, wy, wz),
  });
  for (let wyOb = 202; wyOb <= 398; wyOb += 2) {
    const curArchSample = compute3DElevatedArchSpline({
      sourceId: "n-a",
      targetId: "n-b",
      sWx: 200,
      sWy: 300,
      sWz: 0,
      tWx: 760,
      tWy: 300,
      tWz: 0,
      algo: "dag_layered",
      obstacles3d: [{ id: "n-mid", wx: 480, wy: wyOb, wz: 10, scale3d: 1.0 }],
      projectPoint: (wx, wy, wz) => rigArch3d.projectPoint(wx, wy, wz),
    });
    const liftJump = Math.abs(curArchSample.archLiftZ - prevArchSample.archLiftZ);
    const latJump = Math.abs(curArchSample.lateralShift - prevArchSample.lateralShift);
    assert.ok(
      liftJump < 4.5 && latJump < 7.5,
      `3D obstacle arch must vary continuously across wy=${wyOb} (liftJump=${liftJump}, latJump=${latJump})`,
    );
    prevArchSample = curArchSample;
  }
  const stepped3d = stepEdgeSplineOffsets3D(
    { archLiftZ: 40, lateralShift: 0 },
    { archLiftZ: 120, lateralShift: -42 },
    1 / 60,
  );
  assert.ok(
    stepped3d.archLiftZ > 42 && stepped3d.archLiftZ < 48,
    `stepEdgeSplineOffsets3D smoothly damps 3D arch lift (got ${stepped3d.archLiftZ})`,
  );
  assert.ok(
    stepped3d.lateralShift < -2 && stepped3d.lateralShift > -7,
    `stepEdgeSplineOffsets3D smoothly damps 3D lateral shift (got ${stepped3d.lateralShift})`,
  );

  // Restore default state for subsequent tests
  applyPersistedCanvasViewportState({
    panX: 54,
    panY: 38,
    zoom: 0.92,
    cameraYaw: -0.14,
    cameraPitch: 0.72,
    viewMode: "3d",
    viewPreset: "3d_iso",
    layoutAlgo: "dag_layered",
  });
});

test("branch pivots inspect scene ownership only when the host lacks metadata", () => {
  let branchReads = 0;
  let idReads = 0;
  const main = {
    get branch_id() { branchReads++; return "main"; },
    get node_id() { idReads++; return "#base"; },
  };
  const branch = "what-if/alternative";
  const detail = {
    branch_id: branch, parent_branch_id: "main", pivot_node_id: "#base", case_id: "case",
    title: "Alternative", hypothesis: "Try a different plan", node_count: 1,
  };
  const known = resolveWhatIfBranchesByPivot(["main", branch], [detail], [main]);
  assert.equal(known.byPivotNodeId.get("base")?.[0]?.branch_id, branch);
  assert.equal(branchReads, 0);
  assert.equal(idReads, 0);

  const step = { branch_id: branch, node_id: "#new", causes: ["#base"] };
  const explicit = resolveWhatIfBranchesByPivot([branch], undefined, [
    main, { ...step, is_branch_step: true },
  ]);
  assert.equal(explicit.details[0].pivot_node_id, "base");
  assert.equal(idReads, 0);

  const legacy = resolveWhatIfBranchesByPivot([branch], undefined, [
    { branch_id: branch, node_id: "base" }, step, main,
  ]);
  assert.equal(legacy.details[0].node_count, 1);
  assert.equal(legacy.details[0].pivot_node_id, "base");
  assert.equal(idReads, 1);
});

test("Mutation History Diff View & Parallel What-If Bottom Dock / Pivot Branch Lifecycle", async () => {
  const html = INDEX_HTML;

  // 1. Topbar no longer contains `#branch-select` or `#top-undo-btn` / `.undo-top-btn`
  assert.equal(html.includes('id="branch-select"'), false);
  assert.equal(html.includes('id="top-undo-btn"'), false);
  assert.equal(html.includes("undo-top-btn"), false);

  // 2. Bottom Dock has `what-if` tab (`#bottom-dock-tab-whatif`), horizontal tab slider (`.aeon-dock-tab-slider`),
  //    summary strip (`[data-bottom-dock-summary-for="what-if"]`), and Layer 2 branch comparison panel (`#bottom-dock-panel-whatif`).
  //    What-If inner controls and branch track live solely in `WhatIfDockIsland.tsx` (PIT-02).
  assert.ok(html.includes('class="aeon-dock-tab-slider"'));
  assert.ok(html.includes('id="bottom-dock-tab-whatif"'));
  assert.ok(html.includes('data-bottom-dock-tab="what-if"'));
  assert.ok(html.includes('data-bottom-dock-summary-for="what-if"'));
  // The mainline mode pill and summary copy are rendered at runtime from I18N (`whatif.modeMain` / `whatif.mainSummary`).
  const { I18N } = await import("./browserEntry.ts");
  assert.equal(I18N.zh["whatif.modeMain"], "主线内容（实时保存）");
  assert.equal(I18N.zh["whatif.mainSummary"], "当前处于主线视图，可随时对比或新建平行方案");
  assert.equal(html.includes("现实主线"), false);
  assert.ok(html.includes('id="bottom-dock-panel-whatif"'));
  assert.ok(html.includes('data-bottom-dock-panel="what-if"'));
  assert.ok(html.includes('data-react-island="whatif-dock"'));
  const whatIfDockIslandMarkup = readFileSync(
    new URL("./workbench/ui/WhatIfDockIsland.tsx", import.meta.url),
    "utf8",
  );
  for (const id of [
    'id="whatif-main-branch-btn"',
    'id="whatif-show-all-toggle-btn"',
    'data-whatif-action="toggle-show-all"',
    'id="whatif-branches-track"',
    'id="whatif-new-branch-btn"',
  ]) {
    assert.equal(html.includes(id), false, `PIT-02: ${id} lives only in WhatIfDockIsland.tsx`);
    assert.ok(whatIfDockIslandMarkup.includes(id), `WhatIfDockIsland.tsx missing ${id}`);
  }
  assert.equal(
    html.includes('id="create-whatif-modal"'),
    false,
    "CreateWhatIfDialog migrated to React Base UI (PIT-02 single markup source)",
  );

  // 2.5 Branch node visibility rules (`shouldShowNodeInBranchView`):
  //     - On `main` with `showAllWhatIfBranches = false`: only `main` nodes are shown (`what-if/*` nodes hidden)
  assert.equal(shouldShowNodeInBranchView("main", "main", false), true);
  assert.equal(shouldShowNodeInBranchView("what-if/accept-offer", "main", false), false);
  //     - On `what-if/accept-offer` with `showAllWhatIfBranches = false`: `main` + `what-if/accept-offer` shown, other branches hidden
  assert.equal(shouldShowNodeInBranchView("main", "what-if/accept-offer", false), true);
  assert.equal(shouldShowNodeInBranchView("what-if/accept-offer", "what-if/accept-offer", false), true);
  assert.equal(shouldShowNodeInBranchView("what-if/other-plan", "what-if/accept-offer", false), false);
  //     - With `showAllWhatIfBranches = true` (`#whatif-show-all-toggle-btn` active): all `what-if/*` branches shown even on `main`
  assert.equal(shouldShowNodeInBranchView("what-if/accept-offer", "main", true), true);
  assert.equal(shouldShowNodeInBranchView("what-if/other-plan", "main", true), true);

  // 2.6 What-If view state machine (`stepWhatIfViewState`):
  //     Regression test: Mainline -> Compare All Schemes -> Specific Branch -> Click Layer-1 Status Pill
  //     must return cleanly to Mainline (`activeBranchId = "main"`, `showAllBranches = false`, `resolvedMode = "main"`),
  //     never leaving `showAllBranches = true` stale in the background.
  const s0 = { activeBranchId: "main", showAllBranches: false };
  const s1 = stepWhatIfViewState(s0, { type: "toggle_show_all" });
  assert.deepEqual(s1, {
    activeBranchId: "main",
    showAllBranches: true,
    changed: true,
    resolvedMode: "compare-all",
  });
  const s2 = stepWhatIfViewState(s1, { type: "select_branch", branchId: "what-if/accept-offer" });
  assert.deepEqual(s2, {
    activeBranchId: "what-if/accept-offer",
    showAllBranches: false,
    changed: true,
    resolvedMode: "branch",
  });
  const s3 = stepWhatIfViewState(s2, { type: "click_status_pill" });
  assert.deepEqual(s3, {
    activeBranchId: "main",
    showAllBranches: false,
    changed: true,
    resolvedMode: "main",
  });
  // Clicking the Layer-1 status pill directly from Compare All Schemes also returns to Mainline:
  const sCompareToMain = stepWhatIfViewState(s1, { type: "click_status_pill" });
  assert.deepEqual(sCompareToMain, {
    activeBranchId: "main",
    showAllBranches: false,
    changed: true,
    resolvedMode: "main",
  });
  // Clicking Compare All Schemes while on a specific branch resets `activeBranchId` to `"main"` and enters `"compare-all"`:
  const sBranchToCompare = stepWhatIfViewState(s2, { type: "toggle_show_all" });
  assert.deepEqual(sBranchToCompare, {
    activeBranchId: "main",
    showAllBranches: true,
    changed: true,
    resolvedMode: "compare-all",
  });

  // 3. Right Document Drawer mounts `#doc-mutation-diff-panel` host; inner controls live solely in `DocMutationDiffIsland.tsx` (PIT-02)
  assert.ok(html.includes('id="doc-mutation-diff-panel"'));
  assert.ok(html.includes('data-react-island="doc-mutation-diff"'));
  const docDiffIslandMarkup = readFileSync(
    new URL("./workbench/ui/DocMutationDiffIsland.tsx", import.meta.url),
    "utf8",
  );
  for (const id of [
    'id="diff-revert-mutation-btn"',
    'id="diff-close-btn"',
    'id="doc-mutation-diff-body"',
  ]) {
    assert.equal(html.includes(id), false, `PIT-02: ${id} lives only in DocMutationDiffIsland.tsx`);
    assert.ok(docDiffIslandMarkup.includes(id), `DocMutationDiffIsland.tsx missing ${id}`);
  }
  const drawerEditorCss = readFileSync(new URL("./styles/drawer-editor.css", import.meta.url), "utf8");
  for (const cls of [".diff-line-num", ".diff-line-sign", ".diff-line-text"]) {
    assert.ok(drawerEditorCss.includes(`${cls} {`), `drawer-editor.css must style ${cls} rendered by DocMutationDiffIsland`);
  }

  // 4. `computeMarkdownLineDiff` & `resolveMutationBeforeAfterMarkdown` compute exact line diffs
  const beforeMd = [
    "---",
    "case_id: 2025-w-partnership",
    "---",
    "- [fact] #f-101 @2026-06-17 @W女士 签署合作意向书",
  ].join("\n");
  const afterMd = [
    "---",
    "case_id: 2025-w-partnership",
    "---",
    "- [fact] #f-101 @2026-06-17 @W女士 签署合作意向书（补充共管条款）",
    "- [decision] #d-102 @2026-06-18 启动共管账户核验",
  ].join("\n");
  const diffRes = computeMarkdownLineDiff(beforeMd, afterMd);
  assert.equal(diffRes.removedCount, 1);
  assert.equal(diffRes.addedCount, 2);
  assert.ok(diffRes.lines.some((l) => l.kind === "del" && l.text.includes("#f-101")));
  assert.ok(diffRes.lines.some((l) => l.kind === "add" && l.text.includes("#d-102")));

  const resolvedPair = resolveMutationBeforeAfterMarkdown(
    "mut-2",
    [
      {
        mutation_id: "mut-3",
        case_id: "2025-w-partnership",
        file_path: "cases/2025-w-partnership.md",
        source_channel: "codemirror-live",
        created_at: "2026-06-19",
        summary: "Write #3",
        previous_markdown: afterMd,
      },
      {
        mutation_id: "mut-2",
        case_id: "2025-w-partnership",
        file_path: "cases/2025-w-partnership.md",
        source_channel: "mcp:cursor",
        created_at: "2026-06-18",
        summary: "Write #2 (#d-102)",
        previous_markdown: beforeMd,
      },
    ],
    "cases/2025-w-partnership.md",
    "# Latest content\n",
  );
  assert.equal(resolvedPair.beforeMarkdown, beforeMd);
  assert.equal(resolvedPair.afterMarkdown, afterMd);
  const edit = resolvedPair.mutation!;
  const damaged = { ...edit, mutation_id: "damaged", snapshot_unavailable: true, previous_markdown: "" };
  const newer = { ...edit, mutation_id: "newer", previous_markdown: afterMd };
  const recent = [newer, damaged, edit];
  const resolve = (id: string) => resolveMutationBeforeAfterMarkdown(id, recent, edit.file_path!, "# Latest");
  assert.equal(resolve("damaged").unavailable, "before");
  assert.equal(resolve(edit.mutation_id).unavailable, "after");
  assert.equal(resolve(edit.mutation_id).afterMarkdown, null);
  // An explicitly empty version is valid. Never skip over it to a later edit.
  damaged.snapshot_unavailable = false;
  assert.equal(resolve(edit.mutation_id).afterMarkdown, "");

  // 5. `resolveWhatIfBranchesByPivot` groups counterfactual branches by pivot node ID
  const pivotMap = resolveWhatIfBranchesByPivot(
    ["what-if/escrow-guard"],
    [
      {
        branch_id: "what-if/escrow-guard",
        parent_branch_id: "main",
        pivot_node_id: "#f-101",
        case_id: "2025-w-partnership",
        title: "假设引入第三方共管账户",
        hypothesis: "首期风险敞口下降 80%",
        node_count: 2,
      },
    ],
  );
  assert.ok((pivotMap.byPivotNodeId.get("f-101") ?? []).some((d) => d.branch_id === "what-if/escrow-guard"));

  // 6. 3-Layer What-If Counterfactual Branch & Mainline Distinction Architecture:
  //    (a) Visual Encoding Layer (`resolveWhatIfBranchVisualToken` & `WHAT_IF_BRANCH_PALETTES`):
  //        - Zero color collision with any mainline theme primary (`#38BDF8`, `#06B6D4`, `#14B8A6`, `#10B981`)
  const mainlinePrimarySet = new Set(["#38BDF8", "#06B6D4", "#14B8A6", "#10B981"]);
  for (const spec of WHAT_IF_BRANCH_PALETTES) {
    assert.equal(
      mainlinePrimarySet.has(spec.accentHex.toUpperCase()),
      false,
      `What-If palette ${spec.id} (${spec.accentHex}) must never collide with mainline theme colors`,
    );
  }
  const orderedBranches = ["what-if/escrow-guard", "what-if/accept-offer", "what-if/abort-deal"];
  const tok0 = resolveWhatIfBranchVisualToken("what-if/escrow-guard", orderedBranches);
  const tok1 = resolveWhatIfBranchVisualToken("what-if/accept-offer", orderedBranches);
  const tok2 = resolveWhatIfBranchVisualToken("what-if/abort-deal", orderedBranches);
  assert.equal(tok0.shortLabel, "escrow-guard");
  assert.equal(tok0.accentHex, "#A855F7"); // Electric Violet
  assert.equal(tok1.accentHex, "#C5D11B"); // Citron
  assert.equal(tok2.accentHex, "#D946EF"); // Orchid
  assert.notEqual(tok0.accentHex, tok1.accentHex);
  assert.notEqual(tok1.accentHex, tok2.accentHex);

  //        - Semantic separation (`docs/standards/schemas-and-modes.md` §6.2): no branch may read as `falsified`
  //          (`#F43F5E`) or `stale` (`#F59E0B`), nor as a mainline theme accent
  const toOklab = (hex: string): [number, number, number] => {
    const lin = (c: number) => {
      const v = c / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    const h = hex.replace("#", "");
    const [r, g, b] = [0, 2, 4].map((i) => lin(parseInt(h.slice(i, i + 2), 16)));
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
  };
  const deltaE = (a: string, b: string) => {
    const [pa, pb] = [toOklab(a), toOklab(b)];
    return Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]);
  };
  const hueGap = (a: string, b: string) => {
    const hue = (hex: string) => {
      const [, ca, cb] = toOklab(hex);
      return ((Math.atan2(cb, ca) * 180) / Math.PI + 360) % 360;
    };
    const d = Math.abs(hue(a) - hue(b)) % 360;
    return Math.min(d, 360 - d);
  };
  for (const spec of WHAT_IF_BRANCH_PALETTES) {
    for (const statusHex of ["#F43F5E", "#F59E0B"]) {
      assert.ok(
        hueGap(spec.accentHex, statusHex) >= 30 && deltaE(spec.accentHex, statusHex) >= 0.07,
        `What-If palette ${spec.id} (${spec.accentHex}) reads too close to status ${statusHex}`,
      );
    }
    for (const accentHex of mainlinePrimarySet) {
      assert.ok(
        deltaE(spec.accentHex, accentHex) >= 0.07,
        `What-If palette ${spec.id} (${spec.accentHex}) reads too close to mainline accent ${accentHex}`,
      );
    }
  }
  for (let i = 0; i < WHAT_IF_BRANCH_PALETTES.length; i++) {
    for (let j = i + 1; j < WHAT_IF_BRANCH_PALETTES.length; j++) {
      const [a, b] = [WHAT_IF_BRANCH_PALETTES[i], WHAT_IF_BRANCH_PALETTES[j]];
      assert.ok(deltaE(a.accentHex, b.accentHex) >= 0.05, `What-If palettes ${a.id} and ${b.id} look alike`);
    }
  }

  //    (b) Interactive Focus & Spotlight Layer (`computeNodeBranchFocusProfile`):
  //        - Single-branch view (`activeBranchId = "what-if/escrow-guard"`, `showAllWhatIfBranches = false`) keeps
  //          active branch nodes (`1.0`) and their mainline pivot (`#f-101` -> `1.0`) crisp while softening
  //          unrelated mainline background nodes (`0.66`).
  const singleBranchFocusCtx = {
    activeBranchId: "what-if/escrow-guard",
    showAllWhatIfBranches: false,
    hoveredBranchId: null,
    pivotNodeIdsByBranch: new Map([
      ["what-if/escrow-guard", "f-101"],
      ["what-if/accept-offer", "d-102"],
    ]),
  };
  const focusActiveBranchNode = computeNodeBranchFocusProfile(
    "h-901",
    "what-if/escrow-guard",
    singleBranchFocusCtx,
  );
  assert.equal(focusActiveBranchNode.alphaMultiplier, 1.0);
  const focusPivotMainNode = computeNodeBranchFocusProfile(
    "f-101",
    "main",
    singleBranchFocusCtx,
  );
  assert.equal(focusPivotMainNode.alphaMultiplier, 1.0);
  assert.equal(focusPivotMainNode.isFocusedPivot, true);
  const focusUnrelatedMainNode = computeNodeBranchFocusProfile(
    "f-205",
    "main",
    singleBranchFocusCtx,
  );
  assert.equal(focusUnrelatedMainNode.alphaMultiplier, 0.66);

  //        - Bottom Dock Hover Spotlight (`hoveredBranchId = "what-if/accept-offer"`) highlights the hovered
  //          branch (`1.0`) + its mainline pivot (`#d-102` -> `1.0`) and dims other branches (`0.22`) and
  //          unrelated mainline nodes (`0.46`).
  const hoverBranchCtx = {
    ...singleBranchFocusCtx,
    showAllWhatIfBranches: true,
    hoveredBranchId: "what-if/accept-offer",
  };
  assert.equal(
    computeNodeBranchFocusProfile("h-902", "what-if/accept-offer", hoverBranchCtx).alphaMultiplier,
    1.0,
  );
  assert.equal(
    computeNodeBranchFocusProfile("d-102", "main", hoverBranchCtx).alphaMultiplier,
    1.0,
  );
  assert.equal(
    computeNodeBranchFocusProfile("h-901", "what-if/escrow-guard", hoverBranchCtx).alphaMultiplier,
    0.22,
  );
  assert.equal(
    computeNodeBranchFocusProfile("f-205", "main", hoverBranchCtx).alphaMultiplier,
    0.46,
  );

  //        - Hovering the `main` button (`hoveredBranchId = "main"`) spotlights all mainline nodes (`1.0`)
  //          and dims counterfactual branches (`0.24`).
  const hoverMainCtx = {
    ...singleBranchFocusCtx,
    showAllWhatIfBranches: true,
    hoveredBranchId: "main",
  };
  assert.equal(
    computeNodeBranchFocusProfile("f-205", "main", hoverMainCtx).alphaMultiplier,
    1.0,
  );
  assert.equal(
    computeNodeBranchFocusProfile("h-901", "what-if/escrow-guard", hoverMainCtx).alphaMultiplier,
    0.24,
  );

  //    (c) Spatial Swimlane Layer (`computeWhatIfSwimlaneOffsets`):
  //        - Preserves 100% invariant mainline `(dx, dy)` offsets and places each counterfactual branch
  //          into a dedicated horizontal swimlane strictly below `main`.
  const mainOffsets = new Map<string, { dx: number; dy: number }>([
    ["f-101::main", { dx: 38, dy: 58 }],
    ["d-102::main", { dx: 326, dy: 58 }],
  ]);
  const swimlaneRes = computeWhatIfSwimlaneOffsets({
    mainOffsets,
    whatIfNodes: [
      {
        node_id: "#wi-201",
        branch_id: "what-if/escrow-guard",
        event_time: "2026-06-18",
        rank: 3,
      },
      {
        node_id: "#wi-202",
        branch_id: "what-if/escrow-guard",
        event_time: "2026-06-25",
        rank: 4,
      },
      {
        node_id: "#wi-301",
        branch_id: "what-if/accept-offer",
        event_time: "2026-06-26",
        rank: 4,
      },
    ],
    edges: [
      { source_id: "#f-101", target_id: "#wi-201", branch_id: "what-if/escrow-guard" },
      { source_id: "#wi-201", target_id: "#wi-202", branch_id: "what-if/escrow-guard" },
      { source_id: "#d-102", target_id: "#wi-301", branch_id: "what-if/accept-offer" },
    ],
    mode: "2d",
    orderedBranchIds: ["what-if/escrow-guard", "what-if/accept-offer"],
  });
  assert.equal(swimlaneRes.swimlanes.length, 2);
  const [band0, band1] = swimlaneRes.swimlanes;
  assert.equal(band0.branchId, "what-if/escrow-guard");
  assert.equal(band0.pivotNodeId, "f-101");
  assert.equal(band1.branchId, "what-if/accept-offer");
  assert.equal(band1.pivotNodeId, "d-102");
  assert.ok(band0.localMinY > 58, "First What-If swimlane sits strictly below mainline nodes");
  assert.ok(
    band1.localMinY > band0.localMaxY,
    "Second What-If swimlane stacks strictly below first swimlane",
  );
  // Intra-branch DAG nodes flow Left -> Right (`wi-202` is strictly right of `wi-201`)
  const wi201Pos = swimlaneRes.nodeOffsets.get("wi-201::what-if/escrow-guard")!;
  const wi202Pos = swimlaneRes.nodeOffsets.get("wi-202::what-if/escrow-guard")!;
  assert.ok(wi202Pos.dx > wi201Pos.dx, "Downstream node in swimlane flows Left -> Right");
});

test("i18n dictionary covers every data-i18n* attribute and t()/tf() key without raw key fallback or narrow jargon", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const { I18N } = await import("./browserEntry.ts");

  const srcDir = path.dirname(new URL(import.meta.url).pathname);
  const mainRs = fs.readFileSync(path.resolve(srcDir, "../index.html"), "utf8");
  // The HUD runtime is `browserEntry.ts` plus the domain modules under `workbench/`.
  const workbenchDir = path.resolve(srcDir, "./workbench");
  const hudRuntimeFiles = [
    path.resolve(srcDir, "./browserEntry.ts"),
    ...fs
      .readdirSync(workbenchDir, { recursive: true })
      .map(String)
      .filter((file) => file.endsWith(".ts"))
      .sort()
      .map((file) => path.resolve(workbenchDir, file)),
  ];
  const browserTs = hudRuntimeFiles.map((file) => fs.readFileSync(file, "utf8")).join("\n");

  const requiredKeys = new Set<string>();
  const attrRegex = /data-i18n(?:-placeholder|-title)?="([^"]+)"/g;
  for (const content of [mainRs, browserTs]) {
    let m: RegExpExecArray | null;
    while ((m = attrRegex.exec(content)) !== null) {
      requiredKeys.add(m[1]);
    }
  }

  const callRegex = /\btf?\(\s*"([a-zA-Z0-9_.]+)"/g;
  {
    let m: RegExpExecArray | null;
    while ((m = callRegex.exec(browserTs)) !== null) {
      requiredKeys.add(m[1]);
    }
  }

  assert.ok(requiredKeys.size >= 140, `Expected >= 140 i18n keys, found ${requiredKeys.size}`);

  for (const key of requiredKeys) {
    assert.ok(
      typeof I18N.zh[key] === "string" && I18N.zh[key] !== key && I18N.zh[key].trim().length > 0,
      `Missing or raw-key zh translation for "${key}"`,
    );
    assert.ok(
      typeof I18N.en[key] === "string" && I18N.en[key] !== key,
      `Missing or raw-key en translation for "${key}"`,
    );
  }

  // Ensure narrow scenario-specific or internal system terms are not in user-facing zh copy
  const allZhCopy = Object.values(I18N.zh).join("\n");
  for (const forbidden of [
    "现实主线",
    "反事实",
    "双时态",
    "项目案卷",
    "主干 .md",
    "如果当初",
    "如果当时",
  ]) {
    assert.equal(
      allZhCopy.includes(forbidden),
      false,
      `Expected user-facing zh copy not to contain narrow/internal term "${forbidden}"`,
    );
  }

  // Toolbar labels for layout and theme are concise without parenthetical (默认)/(推荐) suffixes
  assert.equal(I18N.zh["theme.cosmos"], "深空星图");
  assert.equal(I18N.zh["layout.dag"], "逻辑层级排列");
  assert.equal(I18N.zh["layout.chrono"], "时间先后排列");
  assert.equal(I18N.zh["layout.radial"], "核心主题聚合");
  assert.equal(I18N.zh["layout.matrix"], "紧凑网格平铺");
  assert.equal(I18N.en["theme.cosmos"], "Deep Cosmos");
  assert.equal(I18N.en["layout.dag"], "Logical Hierarchy");

  // Bottom-left settings button in ribbon uses gear icon (mgc_settings_1_line)
  assert.ok(
    mainRs.includes('id="ribbon-settings-btn"') &&
      mainRs.includes('data-mgc="mgc_settings_1_line"'),
  );

  // CodeMirror 6 editor enables drawSelection blinking caret and text cursor styling
  assert.ok(browserTs.includes("drawSelection({ cursorBlinkRate: 530 })"));
  assert.ok(WORKBENCH_CSS.includes("caret-color: #FAF9F5 !important;"));
  assert.ok(WORKBENCH_CSS.includes("cursor: text !important;"));

});

test("What-If swimlane title drag, promote/discard confirmation popover, and undo compatibility", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const {
    applySwimlaneDragDelta,
    createInitialWhatIfConfirmPopoverState,
    resolveCanvasCursorStyle,
    resolveMutationBeforeAfterMarkdown,
    stepWhatIfConfirmPopoverState,
  } = await import("./browserEntry.ts");

  // 1. Swimlane header drag snapshot & delta updates all counterfactual nodes in the swimlane
  const customMap = new Map<string, { wx: number; wy: number }>();
  const dragRes = applySwimlaneDragDelta(
    {
      caseId: "2025-w-partnership",
      branchId: "what-if/escrow-guard",
      mode: "2d",
      nodes: [
        { cleanId: "h-901", customKey: "2d::h-901::what-if/escrow-guard", startWx: 120, startWy: 240 },
        { cleanId: "d-902", customKey: "2d::d-902::what-if/escrow-guard", startWx: 408, startWy: 240 },
      ],
    },
    64.4,
    -32.2,
    customMap,
  );
  assert.equal(dragRes.movedCount, 2);
  assert.deepEqual(customMap.get("2d::h-901::what-if/escrow-guard"), { wx: 184, wy: 208 });
  assert.deepEqual(customMap.get("2d::d-902::what-if/escrow-guard"), { wx: 472, wy: 208 });

  // Cursor feedback for swimlane header hover ("grab") and active drag ("grabbing")
  assert.equal(
    resolveCanvasCursorStyle({
      isDraggingCanvas: false,
      isOrbitDragging: false,
      isDraggingNode: false,
      isDraggingSwimlane: false,
      isHoveringSourceChip: false,
      isHoveringSwimlaneHeader: true,
      isHoveringNode: false,
    }),
    "grab",
  );
  assert.equal(
    resolveCanvasCursorStyle({
      isDraggingCanvas: false,
      isOrbitDragging: false,
      isDraggingNode: false,
      isDraggingSwimlane: true,
      isHoveringSourceChip: false,
      isHoveringSwimlaneHeader: true,
      isHoveringNode: false,
    }),
    "grabbing",
  );

  // 2. Promote / Discard secondary confirmation popover state machine
  let popState = createInitialWhatIfConfirmPopoverState();
  assert.equal(popState.isOpen, false);

  popState = stepWhatIfConfirmPopoverState(popState, {
    type: "open",
    action: "promote",
    branchId: "what-if/escrow-guard",
  });
  assert.equal(popState.isOpen, true);
  assert.equal(popState.action, "promote");
  assert.equal(popState.branchId, "what-if/escrow-guard");

  // Triggering the opposite action on the same branch switches the popover in-place
  popState = stepWhatIfConfirmPopoverState(popState, {
    type: "open",
    action: "discard",
    branchId: "what-if/escrow-guard",
  });
  assert.equal(popState.isOpen, true);
  assert.equal(popState.action, "discard");
  assert.equal(popState.branchId, "what-if/escrow-guard");

  // Clicking the same trigger button again toggles it closed
  popState = stepWhatIfConfirmPopoverState(popState, {
    type: "open",
    action: "discard",
    branchId: "what-if/escrow-guard",
  });
  assert.equal(popState.isOpen, false);

  // Re-open and cancel
  popState = stepWhatIfConfirmPopoverState(popState, {
    type: "open",
    action: "promote",
    branchId: "what-if/escrow-guard",
  });
  assert.equal(popState.isOpen, true);
  popState = stepWhatIfConfirmPopoverState(popState, { type: "cancel" });
  assert.equal(popState.isOpen, false);

  // 3. Diff view compatibility for `what-if:discard`
  const diffPreview = resolveMutationBeforeAfterMarkdown(
    "mut-discard-check",
    [
      {
        mutation_id: "mut-discard-check",
        case_id: "2025-w-partnership",
        source_channel: "what-if:discard",
        created_at: "2026-07-01T00:00:00Z",
        summary: "Discard what-if/undo-check",
        previous_markdown: "## what-if/undo-check\n- [decision] #wi-1 分阶段托管资金并设置里程碑验收\n",
      },
    ],
    "cases/2025-w-partnership.md",
    "# Mainline\n",
  );
  assert.ok(diffPreview.beforeMarkdown?.includes("what-if/undo-check"));
  assert.equal(diffPreview.afterMarkdown, "");

  // 4. `#whatif-confirm-popover` lives solely in `WhatIfDockIsland.tsx` (PIT-02)
  const whatIfIslandPop = readFileSync(
    new URL("./workbench/ui/WhatIfDockIsland.tsx", import.meta.url),
    "utf8",
  );
  assert.equal(INDEX_HTML.includes('id="whatif-confirm-popover"'), false);
  assert.ok(whatIfIslandPop.includes('id="whatif-confirm-popover"'));
});

test("Canvas backdrop paints the theme ground inside the Tauri window", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const { drawScreenBackdrop } = await import("./workbench/canvas/drawPrimitives.ts");
  const { resolveFrameTheme } = await import("./workbench/canvas/theme/frameTheme.ts");

  // The desktop host never presents a native wgpu surface behind the webview, so no canvas pass
  // may skip its ground on the assumption that one exists (PIT-28).
  const canvasDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), "./workbench/canvas");
  for (const file of fs.readdirSync(canvasDir, { recursive: true }).map(String)) {
    if (!file.endsWith(".ts")) continue;
    const source = fs.readFileSync(path.resolve(canvasDir, file), "utf8");
    assert.ok(!source.includes("isNativeTauriWindow"), `${file} must not gate drawing on the Tauri window`);
  }

  const recordBackdrop = (theme: string, mode: "2d" | "3d") => {
    const calls: string[] = [];
    let fillStyle = "";
    const ctx = {
      canvas: { width: 800, height: 600 },
      get fillStyle() {
        return fillStyle;
      },
      set fillStyle(value: string) {
        fillStyle = value;
      },
      clearRect: (x: number, y: number, w: number, h: number) => calls.push(`clear ${x},${y},${w},${h}`),
      fillRect: (x: number, y: number, w: number, h: number) => calls.push(`fill ${fillStyle} ${x},${y},${w},${h}`),
    } as unknown as CanvasRenderingContext2D;
    drawScreenBackdrop(ctx, 800, 600, resolveFrameTheme(theme, theme, 1), mode, 0);
    return calls;
  };

  const globals = globalThis as { window?: unknown };
  const previousWindow = globals.window;
  globals.window = { __TAURI_INTERNALS__: { invoke: async () => ({}) }, devicePixelRatio: 1 };
  try {
    const ground3d = recordBackdrop("sky", "3d");
    assert.ok(!ground3d.some((call) => call.startsWith("clear")), "3D ground must not be cleared to the pane");
    assert.equal(ground3d[0], "fill #071213 0,0,800,600");

    // The 2D canvas follows the theme too: its ground and grid dots come from the theme tokens
    const ground2d = recordBackdrop("sky", "2d");
    assert.ok(!ground2d.some((call) => call.startsWith("clear")), "2D ground must not be cleared to the pane");
    assert.equal(ground2d[0], "fill #071213 0,0,800,600");
    assert.ok(ground2d[1].startsWith("fill #182324 "), "grid dots use canvas.grid");
    assert.equal(recordBackdrop("studio", "2d")[0], "fill #0E0E10 0,0,800,600");
  } finally {
    globals.window = previousWindow;
  }
});

test("Per-theme node & edge color unification and subdued territory corner props", async () => {
  const {
    computeTerritoryCornerPropAlpha,
    resolveEdgeEndpointColors,
    statusAccentColor,
  } = await import("./browserEntry.ts");
  const { resolveMeshMaterialPalette } = await import("./meshes3d.ts");
  const { getCanvasTheme } = await import("./workbench/canvas/theme/themeRegistry.ts");

  // 1. Active mainline nodes and positive edges share the exact same signature accent per theme
  const expectedByTheme: Record<string, string> = {
    cosmos: "#5AB8F5",
    sky: "#5CCB8F",
    metropolis: "#8F7CFF",
    oasis: "#2CC5B8",
    studio: "#E8E4DA",
  };

  // An unknown id falls back to the default `studio`, like every other theme lookup; so does the default accent
  assert.equal(getCanvasTheme("no-such-theme").tokens["accent.primary"], expectedByTheme.studio);
  assert.equal(statusAccentColor("active", "main"), expectedByTheme.studio);
  const accentOf = (themeId: string) => getCanvasTheme(themeId).tokens["accent.primary"];

  for (const [themeId, expectedHex] of Object.entries(expectedByTheme)) {
    const nodeHex = statusAccentColor("active", "main", accentOf(themeId));
    assert.equal(nodeHex, expectedHex, `Active node color mismatch for theme ${themeId}`);

    const edgeColors = resolveEdgeEndpointColors({
      mainlineAccentHex: accentOf(themeId),
      sourceAccentHex: nodeHex,
      targetAccentHex: nodeHex,
    });
    assert.equal(edgeColors.startHex, expectedHex);
    assert.equal(edgeColors.midHex, expectedHex);
    assert.equal(edgeColors.endHex, expectedHex);

    // Fallback 3D mesh palette crown/body also aligns with the theme's active hue
    const theme = getCanvasTheme(themeId);
    const meshPalette = resolveMeshMaterialPalette(
      theme.modules.mesh_family,
      { accentHex: theme.tokens["accent.primary"], coreHex: theme.tokens["accent.core"] },
      "active",
      "main",
      true,
    );
    assert.ok(meshPalette.crownBase.length === 3);
  }

  // 2. Positive edges connecting an active node to a stale node (#F59E0B) smoothly gradient between endpoints
  const staleHex = statusAccentColor("stale", "main", accentOf("oasis"));
  assert.equal(staleHex, "#F59E0B");
  const activeToStaleEdge = resolveEdgeEndpointColors({
    mainlineAccentHex: accentOf("oasis"),
    sourceAccentHex: statusAccentColor("active", "main", accentOf("oasis")),
    targetAccentHex: staleHex,
  });
  assert.equal(activeToStaleEdge.startHex, "#2CC5B8");
  assert.equal(activeToStaleEdge.endHex, "#F59E0B");
  assert.notEqual(activeToStaleEdge.midHex, "#2CC5B8");
  assert.notEqual(activeToStaleEdge.midHex, "#F59E0B");

  // 3. Negative edges match falsified nodes (#F43F5E), and what-if edges match branch tokens
  const falsifiedHex = statusAccentColor("falsified", "main", accentOf("cosmos"));
  assert.equal(falsifiedHex, "#F43F5E");
  const negEdge = resolveEdgeEndpointColors({
    mainlineAccentHex: accentOf("cosmos"),
    isNeg: true,
    sourceAccentHex: "#5AB8F5",
    targetAccentHex: falsifiedHex,
  });
  assert.deepEqual(negEdge, {
    startHex: "#F43F5E",
    midHex: "#F43F5E",
    endHex: "#F43F5E",
  });

  // 4. Territory corner decorative elements are whisper-quiet (baseAlpha <= 0.28, top-right NE <= 0.21)
  const idleProp = computeTerritoryCornerPropAlpha(0.0, false);
  const focusedProp = computeTerritoryCornerPropAlpha(1.0, false);
  const dimmedProp = computeTerritoryCornerPropAlpha(1.0, true);

  assert.ok(idleProp.baseAlpha <= 0.17, `Expected idle baseAlpha <= 0.17, got ${idleProp.baseAlpha}`);
  assert.ok(
    focusedProp.baseAlpha <= 0.29,
    `Expected focused baseAlpha <= 0.29, got ${focusedProp.baseAlpha}`,
  );
  assert.ok(
    focusedProp.topRightNeAlpha < focusedProp.baseAlpha && focusedProp.topRightNeAlpha <= 0.21,
    `Expected top-right NE prop alpha <= 0.21, got ${focusedProp.topRightNeAlpha}`,
  );
  assert.ok(dimmedProp.baseAlpha <= 0.07);
});

test("Canvas themes come from one registry: manifests, frame blending and no stray theme ids", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const { I18N } = await import("./browserEntry.ts");
  const { DEFAULT_CANVAS_THEME_ID, getCanvasTheme, listCanvasThemes, nextCanvasThemeId } = await import(
    "./workbench/canvas/theme/themeRegistry.ts"
  );
  const { isModuleTransitioning, resolveFrameTheme, sdfStyleInputs } = await import(
    "./workbench/canvas/theme/frameTheme.ts"
  );
  const { lerpHexColor, lerpHexColorOklab } = await import("./workbench/canvas/theme/themeColor.ts");
  const { themeBranchPalette } = await import("./workbench/canvas/theme/branchPalette.ts");
  const { resolveWhatIfBranchVisualToken } = await import("./diffAndWhatIf.ts");

  // 1. The built-in manifests (generated from `crates/keystave-core/assets/canvas-themes/`) carry exactly
  //    the values signed off in the P4 redesign review (`docs/standards/schemas-and-modes.md` §7.2)
  const pinned = {
    studio: {
      i18n_key: "theme.studio",
      source: "builtin",
      tokens: {
        "canvas.ground": "#0E0E10",
        "canvas.grid": "#1F1F21",
        "accent.primary": "#E8E4DA",
        "accent.core": "#F6F3EC",
        "surface.wall": "#19191C",
        "surface.wallPrinciple": "#1F1E1B",
        "surface.deck": "#1B1B1E",
        "surface.deckPrinciple": "#22211E",
        "surface.plate3d": "#151518",
        "surface.card": "#151518",
        "surface.cardRaised": "#212124",
        "caption.pillFill": "rgba(21, 21, 24, 0.90)",
        "caption.pillStroke": "rgba(232, 228, 218, 0.20)",
      },
      modules: {
        backdrop3d: "dotgrid",
        territory3d: "graphite",
        sculpture3d: "plaster",
        mesh_family: "plaster",
        territory_props: "none",
        edge: "solid",
        backdrop2d: "dots",
        card: "obsidian",
      },
    },
    cosmos: {
      i18n_key: "theme.cosmos",
      source: "builtin",
      tokens: {
        "canvas.ground": "#0B0E15",
        "canvas.grid": "#1B1F27",
        "accent.primary": "#5AB8F5",
        "accent.core": "#9DD3FA",
        "surface.wall": "#151A22",
        "surface.wallPrinciple": "#142028",
        "surface.deck": "#161B25",
        "surface.deckPrinciple": "#16232C",
        "surface.plate3d": "#11151D",
        "surface.card": "#11151D",
        "surface.cardRaised": "#1D222A",
        "caption.pillFill": "rgba(17, 21, 29, 0.88)",
        "caption.pillStroke": null,
      },
      modules: {
        backdrop3d: "starchart",
        territory3d: "indigo",
        sculpture3d: "orrery",
        mesh_family: "plaster",
        territory_props: "astrolabe",
        edge: "filament",
        backdrop2d: "dots",
        card: "obsidian",
      },
    },
    sky: {
      i18n_key: "theme.sky",
      source: "builtin",
      tokens: {
        "canvas.ground": "#071213",
        "canvas.grid": "#182324",
        "accent.primary": "#5CCB8F",
        "accent.core": "#9FE3BE",
        "surface.wall": "#111D1F",
        "surface.wallPrinciple": "#17231B",
        "surface.deck": "#111F21",
        "surface.deckPrinciple": "#19261E",
        "surface.plate3d": "#0D191A",
        "surface.card": "#0D191A",
        "surface.cardRaised": "#192527",
        "caption.pillFill": "rgba(13, 25, 26, 0.90)",
        "caption.pillStroke": "rgba(92, 203, 143, 0.20)",
      },
      modules: {
        backdrop3d: "topo",
        territory3d: "slate",
        sculpture3d: "terrace",
        mesh_family: "frosted",
        territory_props: "survey",
        edge: "ribbon",
        backdrop2d: "dots",
        card: "obsidian",
      },
    },
    metropolis: {
      i18n_key: "theme.metropolis",
      source: "builtin",
      tokens: {
        "canvas.ground": "#0F0D15",
        "canvas.grid": "#201E27",
        "accent.primary": "#8F7CFF",
        "accent.core": "#C0B4FF",
        "surface.wall": "#1A1822",
        "surface.wallPrinciple": "#1D1C29",
        "surface.deck": "#1C1925",
        "surface.deckPrinciple": "#201F2D",
        "surface.plate3d": "#16141D",
        "surface.card": "#16141D",
        "surface.cardRaised": "#22202A",
        "caption.pillFill": "rgba(22, 20, 29, 0.92)",
        "caption.pillStroke": "rgba(143, 124, 255, 0.22)",
      },
      modules: {
        backdrop3d: "motherboard",
        territory3d: "carbon",
        sculpture3d: "mainframe",
        mesh_family: "boardgame",
        territory_props: "helipad",
        edge: "packet",
        backdrop2d: "dots",
        card: "obsidian",
      },
    },
    oasis: {
      i18n_key: "theme.oasis",
      source: "builtin",
      tokens: {
        "canvas.ground": "#130F0C",
        "canvas.grid": "#24201D",
        "accent.primary": "#2CC5B8",
        "accent.core": "#7FE0D6",
        "surface.wall": "#1E1A16",
        "surface.wallPrinciple": "#231F1A",
        "surface.deck": "#211C18",
        "surface.deckPrinciple": "#26231C",
        "surface.plate3d": "#1A1613",
        "surface.card": "#1A1613",
        "surface.cardRaised": "#27221E",
        "caption.pillFill": "rgba(26, 22, 19, 0.88)",
        "caption.pillStroke": null,
      },
      modules: {
        backdrop3d: "flagstone",
        territory3d: "sandstone",
        sculpture3d: "obelisk",
        mesh_family: "contour",
        territory_props: "courtyard",
        edge: "solid",
        backdrop2d: "dots",
        card: "obsidian",
      },
    },
  } as const;
  assert.deepEqual(
    listCanvasThemes().map((theme) => theme.id),
    Object.keys(pinned),
  );
  // Every built-in takes the shared base (§7.1) for the tier, ink, branch, motion and material tokens
  const sharedBase = {
    "tier.principle": "#EDE8D9",
    "ink.primary": "#FAF9F5",
    "ink.body": "#D4D2CA",
    "ink.muted": "#A09D96",
    "ink.faint": "#6C6A64",
    "branch.palette": "auto",
    "motion.transitionSec": "0.44",
    "material.accentMix": "0.38",
  } as const;
  for (const theme of listCanvasThemes()) {
    const { i18n_key, source, modules } = theme;
    const tokens: Record<string, string | null> = { ...theme.tokens };
    for (const [key, value] of Object.entries(sharedBase)) {
      assert.equal(tokens[key], value, `${theme.id} ${key}`);
      delete tokens[key];
    }
    assert.deepEqual({ i18n_key, source, tokens, modules }, pinned[theme.id as keyof typeof pinned]);
    assert.equal(theme.branch_palette.length, 6, `${theme.id} resolves 6 branch colors`);
    assert.deepEqual(theme.module_params, {}, `${theme.id} sets no module params`);
    assert.ok(i18n_key && I18N.zh[i18n_key] && I18N.en[i18n_key], `${theme.id} needs a display name in both languages`);
  }

  // 2. Lookup, default and cycle order; unknown ids resolve to the default theme
  assert.equal(DEFAULT_CANVAS_THEME_ID, "studio");
  assert.equal(getCanvasTheme("no-such-theme").id, "studio");
  assert.equal(getCanvasTheme(undefined).id, "studio");
  assert.equal(nextCanvasThemeId("cosmos"), "sky");
  assert.equal(nextCanvasThemeId("studio"), "cosmos");
  assert.equal(nextCanvasThemeId("no-such-theme"), "studio");

  // 3. The static toolbar droplist (PIT-02: markup stays in index.html) lists the registry themes in order
  const optionIds = [...INDEX_HTML.matchAll(/data-theme-opt="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(
    optionIds,
    listCanvasThemes().map((theme) => theme.id),
  );

  // 4. A FrameTheme blends tokens like the former per-site lerps and cross-dissolves only modules that differ
  const mid = resolveFrameTheme("sky", "cosmos", 0.5);
  assert.equal(mid.blend("accent.primary"), lerpHexColorOklab("#5AB8F5", "#5CCB8F", 0.5));
  assert.equal(mid.blend("canvas.ground"), lerpHexColorOklab("#0B0E15", "#071213", 0.5));
  assert.equal(mid.blend("surface.card"), lerpHexColorOklab("#11151D", "#0D191A", 0.5));
  // In OKLab a switch keeps an even lightness; the sRGB midpoint dips darker (metropolis -> oasis accents)
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const v = parseInt(hex.slice(i, i + 2), 16) / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  assert.ok(luminance(lerpHexColorOklab("#8F7CFF", "#2CC5B8", 0.5)) > luminance(lerpHexColor("#8F7CFF", "#2CC5B8", 0.5)));
  assert.equal(lerpHexColorOklab("#5AB8F5", "#5CCB8F", 1), "#5CCB8F");
  assert.ok(isModuleTransitioning(mid, "territory_props"));
  const midStyles = sdfStyleInputs(mid).styles;
  assert.deepEqual(
    {
      backdrop3d: midStyles.backdrop3d,
      territory3d: midStyles.territory3d,
      sculpture3d: midStyles.sculpture3d,
      prevBackdrop3d: midStyles.prevBackdrop3d,
      prevTerritory3d: midStyles.prevTerritory3d,
      prevSculpture3d: midStyles.prevSculpture3d,
      mix: midStyles.mix,
      accentMix: midStyles.accentMix,
    },
    {
      backdrop3d: "topo",
      territory3d: "slate",
      sculpture3d: "terrace",
      prevBackdrop3d: "starchart",
      prevTerritory3d: "indigo",
      prevSculpture3d: "orrery",
      mix: 0.5,
      accentMix: 0.38,
    },
  );
  // Different modules on both sides: each side keeps its own module's values for the renderer to dissolve
  assert.deepEqual(midStyles.backdropPalette?.[0], [0.0323, 0.0588, 0.0608]);
  assert.deepEqual(midStyles.prevBackdropPalette?.[0], [0.0429, 0.05, 0.0649]);
  assert.notEqual(midStyles.slab, midStyles.prevSlab);
  // The edge style cross-fades its numbers and flips its particle halfway
  assert.equal(mid.edgeStyle.particle, "comet");
  assert.ok(mid.edgeStyle.ribbonWidth > 0 && mid.edgeStyle.ribbonWidth < 6);
  assert.equal(resolveFrameTheme("metropolis", "cosmos", 0.75).edgeStyle.particle, "packet");
  assert.equal(resolveFrameTheme("studio", "studio", 1).edgeStyle.particle, "none");
  const settled = resolveFrameTheme("sky", "cosmos", 1);
  assert.equal(settled.blend("accent.primary"), "#5CCB8F");
  assert.ok(!isModuleTransitioning(settled, "territory_props"));
  assert.equal(resolveFrameTheme("no-such-theme", null, 1).theme.id, "studio");

  // 4b. What-if branches take the active theme's palette (`branch.palette: auto`, §7.3)
  const firstBranch = (themeId: string) =>
    resolveWhatIfBranchVisualToken("what-if/a", ["what-if/a"], themeBranchPalette(getCanvasTheme(themeId)));
  assert.equal(firstBranch("cosmos").accentHex, "#A7B541");
  assert.equal(firstBranch("studio").accentHex, "#A7B541");
  assert.equal(firstBranch("studio").badgeBg, "rgba(167, 181, 65, 0.200)");
  assert.equal(resolveWhatIfBranchVisualToken("what-if/a", ["what-if/a"], []).accentHex, "#A855F7");

  // 5. No theme id literal outside `workbench/canvas/theme/`: render code reads a FrameTheme, HUD code the registry
  const srcDir = path.dirname(new URL(import.meta.url).pathname);
  const themeDir = path.join("workbench", "canvas", "theme");
  // (`sky` and `studio` are left out: they are also ordinary tone and label names.)
  const idLiteral = /["'](cosmos|metropolis|oasis)["']/;
  for (const file of fs.readdirSync(srcDir, { recursive: true }).map(String)) {
    if (!file.endsWith(".ts") || file.endsWith(".test.ts") || file.startsWith(themeDir)) continue;
    const match = fs.readFileSync(path.join(srcDir, file), "utf8").match(idLiteral);
    assert.equal(match, null, `${file} names theme ${match?.[1]}; use the canvas theme registry or a FrameTheme`);
  }
});

test("Vault canvas themes from the snapshot catalog join the registry, with unknown modules replaced", async () => {
  const { BUILTIN_CANVAS_THEMES } = await import("./workbench/canvas/theme/builtinThemes.generated.ts");
  const { applyCanvasThemeCatalog, getCanvasTheme, getCanvasThemeDiagnostics, listCanvasThemes, nextCanvasThemeId } =
    await import("./workbench/canvas/theme/themeRegistry.ts");
  const { resolveFrameTheme } = await import("./workbench/canvas/theme/frameTheme.ts");
  const { getCanvasThemeLabel } = await import("./workbench/toolbar/toolbarUi.ts");
  const { computeSnapshotUiDigest } = await import("./workbench/core/ipc.ts");
  const { wb } = await import("./workbench/core/state.ts");

  const cosmos = BUILTIN_CANVAS_THEMES.find((theme) => theme.id === "cosmos")!;
  const night = {
    ...cosmos,
    id: "my-night",
    name: { zh: "我的夜色", en: "My Night" },
    i18n_key: null,
    source: "vault" as const,
    tokens: { ...cosmos.tokens, "accent.primary": "#7AA2F7" },
    // A module id from a newer build: the HUD keeps the theme and swaps in the default module
    modules: { ...cosmos.modules, backdrop3d: "nebula" },
  };
  const catalog = { themes: [...BUILTIN_CANVAS_THEMES, night], diagnostics: [], revision: "rev-1" };
  try {
    assert.equal(applyCanvasThemeCatalog(catalog), true);
    assert.equal(applyCanvasThemeCatalog(catalog), false, "an unchanged revision is a no-op");
    assert.deepEqual(
      listCanvasThemes().map((theme) => theme.id),
      ["studio", "cosmos", "sky", "metropolis", "oasis", "my-night"],
    );
    assert.equal(nextCanvasThemeId("oasis"), "my-night");
    assert.equal(nextCanvasThemeId("my-night"), "studio");

    const vaultTheme = getCanvasTheme("my-night");
    assert.equal(vaultTheme.modules.backdrop3d, "dotgrid", "the default theme's module");
    assert.ok(getCanvasThemeDiagnostics().some((d) => d.theme_id === "my-night" && d.message.includes("nebula")));
    assert.equal(resolveFrameTheme("my-night", "my-night", 1).blend("accent.primary"), "#7AA2F7");

    const previousLang = wb.currentLang;
    try {
      wb.currentLang = "en";
      assert.equal(getCanvasThemeLabel("my-night"), "My Night");
      assert.equal(getCanvasThemeLabel("sky"), "Contour Map");
      wb.currentLang = "zh";
      assert.equal(getCanvasThemeLabel("my-night"), "我的夜色");
    } finally {
      wb.currentLang = previousLang;
    }

    // A theme file edit changes only the catalog revision, which must still re-sync the HUD
    const base = { active_theme_id: "my-night", canvas_theme_catalog: catalog };
    assert.notEqual(
      computeSnapshotUiDigest(base),
      computeSnapshotUiDigest({ ...base, canvas_theme_catalog: { ...catalog, revision: "rev-2" } }),
    );
  } finally {
    applyCanvasThemeCatalog({ themes: BUILTIN_CANVAS_THEMES, diagnostics: [], revision: "builtin-restore" });
  }
  assert.equal(getCanvasTheme("my-night").id, "studio");
});

test("Canvas theme settings: static gallery cards and a customize panel that drafts an extends theme", async () => {
  const { listCanvasThemes, getCanvasTheme } = await import("./workbench/canvas/theme/themeRegistry.ts");
  const {
    buildCanvasThemeDraft,
    CUSTOMIZABLE_NUMBER_TOKENS,
    CUSTOMIZABLE_THEME_MODULES,
    resolveThemeCustomizeMode,
    suggestCustomThemeId,
    themeDraftFormFromTheme,
    themeParamValues,
  } = await import("./workbench/settings/themeDraftModel.ts");
  const { listModuleParamSpecs } = await import("./workbench/canvas/theme/moduleParams.ts");

  // 1. PIT-02: #settings-canvas-theme-group lives inside SettingsDialog.tsx and its cards/editor live only in SettingsCanvasThemeIsland.tsx
  const settingsDialogSource = readFileSync(
    new URL("./workbench/ui/SettingsDialog.tsx", import.meta.url),
    "utf8",
  );
  assert.equal(INDEX_HTML.includes('id="settings-canvas-theme-group"'), false);
  assert.ok(settingsDialogSource.includes('id="settings-canvas-theme-group"'));
  assert.equal(
    INDEX_HTML.includes('id="canvas-theme-customize"'),
    false,
    "Single markup source (PIT-02): #canvas-theme-customize lives only in SettingsCanvasThemeIsland.tsx",
  );
  const themeIslandMarkup = readFileSync(
    new URL("./workbench/ui/SettingsCanvasThemeIsland.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(themeIslandMarkup.includes('id="canvas-theme-gallery-custom"'));
  for (const id of [
    "theme-gallery-new-btn",
    "canvas-theme-action-bar",
    "theme-current-name",
    "theme-current-badge",
    "theme-action-reset-btn",
    "theme-action-edit-btn",
    "theme-action-edit-label",
    "theme-action-new-btn",
    "theme-custom-title",
    "theme-custom-mode-badge",
    "theme-custom-new-btn",
    "theme-custom-desc",
    "theme-custom-base-field",
    "theme-custom-base",
    "theme-custom-name-field",
    "theme-custom-name-label",
    "theme-custom-name",
    "theme-custom-id-field",
    "theme-custom-id",
    "theme-custom-cancel-btn",
    "theme-custom-save",
    "theme-custom-save-label",
    "theme-custom-status",
    "theme-custom-manage",
    "theme-custom-rename-btn",
    "theme-custom-new-id",
    "theme-custom-rename-confirm",
    "theme-custom-delete-btn",
    "theme-custom-delete-confirm",
  ]) {
    assert.ok(!INDEX_HTML.includes(`id="${id}"`), `Single markup source (PIT-02): #${id} removed from index.html`);
    assert.ok(themeIslandMarkup.includes(`id="${id}"`), `${id} is in SettingsCanvasThemeIsland.tsx`);
  }
  const ids = [...INDEX_HTML.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(
    ids.filter((id, i) => ids.indexOf(id) !== i),
    [],
    "element ids in index.html are unique",
  );
  for (const slot of CUSTOMIZABLE_THEME_MODULES) {
    assert.ok(themeIslandMarkup.includes(`slot: "${slot}"`), `module slot ${slot} present`);
  }
  for (const [token] of CUSTOMIZABLE_NUMBER_TOKENS) {
    assert.ok(themeIslandMarkup.includes(`token: "${token}"`), `number token ${token} present`);
  }
  for (const slot of CUSTOMIZABLE_THEME_MODULES.filter(
    (s) => listModuleParamSpecs(s, getCanvasTheme("cosmos").modules[s]).length > 0,
  )) {
    assert.ok(themeIslandMarkup.includes(`{ slot: "${slot}"`), `param group ${slot} present`);
  }

  // 2. The draft extends the base theme with only what changed
  const cosmos = getCanvasTheme("cosmos");
  const start = themeDraftFormFromTheme(cosmos);
  // Like the panel, a module change re-renders that slot's rows with the new module's values
  const form = {
    ...start,
    name: " Night Desk ",
    id: "night-desk",
    tokens: { ...start.tokens, "accent.primary": "#7aa2f7" },
    modules: { ...start.modules, edge: "packet" },
    params: { ...start.params, edge: themeParamValues(cosmos, "edge", "packet") },
  };
  const result = buildCanvasThemeDraft(form, cosmos, listCanvasThemes());
  assert.deepEqual(result.draft, {
    id: "night-desk",
    name: { zh: "Night Desk", en: "Night Desk" },
    extends: "cosmos",
    tokens: { "accent.primary": "#7AA2F7" },
    modules: { edge: "packet" },
    module_params: {},
  });

  // 2b. Number tokens and params: only values that differ from the base (or a new module's own values)
  const tuned = buildCanvasThemeDraft(
    {
      ...form,
      numberTokens: { ...start.numberTokens, "motion.transitionSec": 0.8 },
      modules: { ...form.modules, territory3d: "graphite", card: "outline" },
      params: {
        ...form.params,
        backdrop3d: { ...start.params.backdrop3d, floor: "#102030" },
        territory3d: { ...themeParamValues(cosmos, "territory3d", "graphite"), deckOpacity: 0.6 },
        card: themeParamValues(cosmos, "card", "outline"),
      },
    },
    cosmos,
    listCanvasThemes(),
  );
  assert.deepEqual(tuned.draft?.tokens, { "accent.primary": "#7AA2F7", "motion.transitionSec": "0.8" });
  assert.deepEqual(tuned.draft?.modules, { territory3d: "graphite", edge: "packet", card: "outline" });
  assert.deepEqual(tuned.draft?.module_params, {
    backdrop3d: { floor: "#102030" },
    territory3d: { deckOpacity: 0.6 },
  });

  // 3. Names, ids and built-in ids are refused before any IPC
  const errorOf = (patch: Partial<typeof form>) =>
    buildCanvasThemeDraft({ ...form, ...patch }, cosmos, listCanvasThemes()).errorKey;
  assert.equal(errorOf({ name: "  " }), "themeCustom.errorName");
  assert.equal(errorOf({ id: "Night Desk" }), "themeCustom.errorId");
  assert.equal(errorOf({ id: "sky" }), "themeCustom.errorBuiltinId");
  // 4. A vault base fills its name and id, and saving under that id updates it in place
  const vaultBase = { ...cosmos, id: "night-desk", i18n_key: null, source: "vault" as const };
  const vaultForm = themeDraftFormFromTheme(vaultBase, "Night Desk");
  assert.equal(vaultForm.id, "night-desk");
  assert.equal(vaultForm.name, "Night Desk");
  assert.equal(themeDraftFormFromTheme(cosmos, "深空星图").id, "", "a built-in base fills no id");
  const update = buildCanvasThemeDraft(
    { ...vaultForm, tokens: { ...vaultForm.tokens, "canvas.ground": "#000000" } },
    vaultBase,
    listCanvasThemes(),
  );
  assert.equal(update.draft?.extends, "night-desk");
  assert.deepEqual(update.draft?.tokens, { "canvas.ground": "#000000" });
  // One name field fills both languages, but an untouched name keeps the theme's own pair
  const bilingual = { ...vaultBase, name: { zh: "夜桌", en: "Night Desk" } };
  assert.deepEqual(
    buildCanvasThemeDraft({ ...vaultForm, name: "夜桌" }, bilingual, listCanvasThemes()).draft?.name,
    { zh: "夜桌", en: "Night Desk" },
  );
  assert.deepEqual(
    buildCanvasThemeDraft({ ...vaultForm, name: "Desk" }, bilingual, listCanvasThemes()).draft?.name,
    { zh: "Desk", en: "Desk" },
  );

  // 5. Mode resolution (create vs update vs fork), in-place built-in customization, and auto-suggested IDs from name
  assert.equal(resolveThemeCustomizeMode({ id: "" }, cosmos), "create");
  assert.equal(resolveThemeCustomizeMode({ id: "cosmos" }, cosmos), "update");
  assert.equal(resolveThemeCustomizeMode({ id: "night-desk" }, cosmos), "create");
  assert.equal(resolveThemeCustomizeMode({ id: "" }, vaultBase), "create");
  assert.equal(resolveThemeCustomizeMode({ id: "night-desk" }, vaultBase), "update");
  assert.equal(resolveThemeCustomizeMode({ id: "night-desk-v2" }, vaultBase), "fork");

  const builtinEdit = buildCanvasThemeDraft(
    { ...start, id: "cosmos", name: "深空星图", tokens: { ...start.tokens, "accent.primary": "#7aa2f7" } },
    cosmos,
    listCanvasThemes(),
  );
  assert.deepEqual(builtinEdit.draft, {
    id: "cosmos",
    name: { zh: "深空星图", en: "Deep Cosmos" },
    extends: "cosmos",
    tokens: { "accent.primary": "#7AA2F7" },
    modules: {},
    module_params: {},
  });

  assert.equal(suggestCustomThemeId("  ", "cosmos", ["cosmos"]), "");
  assert.equal(suggestCustomThemeId("Midnight Aurora", "cosmos", ["cosmos"]), "midnight-aurora");
  assert.equal(suggestCustomThemeId("暗夜星河", "cosmos", ["cosmos"]), "cosmos-custom");
  assert.equal(
    suggestCustomThemeId("暗夜星河", "cosmos", ["cosmos", "cosmos-custom"]),
    "cosmos-custom-2",
  );
  assert.equal(suggestCustomThemeId("深空 02", "cosmos", ["cosmos"]), "cosmos-02");
});

test("Canvas style modules: generated SDF shaders, plugin modules and props painters", async () => {
  const { buildSdfFragmentShaders } = await import("./sdfStudioRenderer.ts");
  const { getSdfStyleRevision, listSdfStyleModules, resolveSdfStyleModule } = await import("./sdf/styleRegistry.ts");
  const { BUILTIN_BACKDROP_MODULES } = await import("./sdf/backdropModules.ts");
  const { listCanvasStyleModuleIds, registerCanvasStyleModule } = await import(
    "./workbench/canvas/theme/styleRegistry.ts"
  );
  const { BUILTIN_CANVAS_THEMES } = await import("./workbench/canvas/theme/builtinThemes.generated.ts");
  const { applyCanvasThemeCatalog, getCanvasTheme, getCanvasThemeDiagnostics } = await import(
    "./workbench/canvas/theme/themeRegistry.ts"
  );
  const { drawTerritorySceneProps3D } = await import("./workbench/canvas/sandboxProps3d.ts");
  const { KeystaveCameraRig3D } = await import("./cameraRig3d.ts");

  // 1. Each slot's chunks are inlined once and dispatched by code: 5 backdrops, 5 architectural plinths,
  //    and 5 sculpture pedestals around the shared layer forms
  const allModules = [
    ...listSdfStyleModules("backdrop3d"),
    ...listSdfStyleModules("territory3d"),
    ...listSdfStyleModules("sculpture3d"),
  ];
  const builtinBackdropCount = listSdfStyleModules("backdrop3d").length;
  const shaders = buildSdfFragmentShaders(allModules);
  assert.deepEqual([...shaders.codes.backdrop3d.values()], [0, 1, 2, 3, 4]);
  assert.deepEqual(
    [...shaders.codes.territory3d.entries()],
    [
      ["territory.indigo", 0],
      ["territory.slate", 1],
      ["territory.carbon", 2],
      ["territory.sandstone", 3],
      ["territory.graphite", 4],
    ],
  );
  assert.equal(shaders.codes.sculpture3d.size, 5);
  for (const source of [shaders.backdrop, shaders.slab, shaders.node]) {
    assert.ok(!source.includes("KS_FN") && !source.includes("/*KS_"), "every placeholder is filled");
  }
  assert.ok(shaders.backdrop.includes("void ks_backdrop_3(") && shaders.backdrop.includes("if (code == 2)"));
  assert.equal(shaders.slab.match(/vec4 ks_territory_\d+\(/g)?.length, 5);
  assert.ok(
    shaders.node.includes("vec2 ksLayerForm(") && shaders.node.includes("float sdChamferBox("),
    "node shader includes the shared layer forms and the faceted primitives every chunk may use",
  );
  assert.equal(resolveSdfStyleModule("backdrop3d", "no-such-module").id, "starchart");

  // 2. A plugin backdrop: added to the generated shader, named by a theme, removed again
  const nebula = {
    id: "nebula",
    slot: "backdrop3d" as const,
    chunk: { key: "backdrop.nebula", glsl: BUILTIN_BACKDROP_MODULES[0].chunk.glsl },
  };
  const night = {
    ...BUILTIN_CANVAS_THEMES[0],
    id: "night",
    i18n_key: null,
    source: "vault" as const,
    modules: { ...BUILTIN_CANVAS_THEMES[0].modules, backdrop3d: "nebula" },
  };
  applyCanvasThemeCatalog({ themes: [...BUILTIN_CANVAS_THEMES, night], diagnostics: [], revision: "style-test" });
  assert.equal(getCanvasTheme("night").modules.backdrop3d, "dotgrid", "unknown until the plugin registers");
  const revisionBefore = getSdfStyleRevision();
  const unregisterNebula = registerCanvasStyleModule(nebula);
  try {
    assert.ok(getSdfStyleRevision() > revisionBefore);
    assert.equal(getCanvasTheme("night").modules.backdrop3d, "nebula", "the theme is re-checked");
    assert.ok(!getCanvasThemeDiagnostics().some((d) => d.theme_id === "night"));
    const withPlugin = buildSdfFragmentShaders([
      ...listSdfStyleModules("backdrop3d"),
      ...allModules.slice(builtinBackdropCount),
    ]);
    assert.equal(withPlugin.codes.backdrop3d.get("backdrop.nebula"), builtinBackdropCount);
    assert.throws(() => registerCanvasStyleModule(nebula), /already registered/);
    assert.throws(
      () => registerCanvasStyleModule({ ...nebula, id: "broken", chunk: { key: "x", glsl: "void main() {}" } }),
      /KS_FN/,
    );
  } finally {
    unregisterNebula();
    applyCanvasThemeCatalog({ themes: BUILTIN_CANVAS_THEMES, diagnostics: [], revision: "builtin-restore" });
  }
  assert.ok(!listCanvasStyleModuleIds("backdrop3d").includes("nebula"));

  // 2b. Edge styles: built-in presets plus validated plugin presets
  const { resolveEdgeStyle } = await import("./workbench/canvas/theme/styleRegistry.ts");
  assert.deepEqual(listCanvasStyleModuleIds("edge"), ["filament", "ribbon", "packet", "solid"]);
  assert.equal(resolveEdgeStyle("no-such-edge").particle, "comet");
  const dotted = {
    id: "dotted",
    slot: "edge" as const,
    style: { ribbonWidth: 2, ribbonAlpha: 0.2, coreWidth: 0.6, particle: "packet" as const },
  };
  const unregisterDotted = registerCanvasStyleModule(dotted);
  try {
    assert.equal(resolveEdgeStyle("dotted"), dotted.style);
    assert.throws(() => registerCanvasStyleModule(dotted), /already registered/);
    assert.throws(
      () => registerCanvasStyleModule({ ...dotted, id: "wide", style: { ...dotted.style, ribbonWidth: 40 } }),
      /ribbonWidth 0–16/,
    );
  } finally {
    unregisterDotted();
  }
  assert.ok(!listCanvasStyleModuleIds("edge").includes("dotted"));

  // 3. Territory props: `none` draws nothing, a plugin painter gets the corner anchors
  const rig = new KeystaveCameraRig3D({ yaw: 0.7, pitch: 0.6, lookAtX: 0, lookAtY: 0, orthoBlend: 0.42 });
  const calls: string[] = [];
  const ctx = new Proxy({ globalAlpha: 1 } as Record<string, unknown>, {
    get: (target, prop: string) =>
      prop in target ? target[prop] : (...args: unknown[]) => calls.push(`${prop}(${args.length})`),
  }) as unknown as CanvasRenderingContext2D;
  drawTerritorySceneProps3D(ctx, "none", 0, 0, 400, 300, rig, 0.5, 1);
  assert.deepEqual(calls, ["save(0)", "restore(0)"]);

  const painted: Array<{ ne: { x: number; y: number }; isDimmed: boolean }> = [];
  const unregisterLanterns = registerCanvasStyleModule({
    id: "lanterns",
    slot: "territory_props",
    draw: (args) => painted.push({ ne: args.ne, isDimmed: args.isDimmed }),
  });
  try {
    assert.ok(listCanvasStyleModuleIds("territory_props").includes("lanterns"));
    drawTerritorySceneProps3D(ctx, "lanterns", 0, 0, 400, 300, rig, 0.5, 1);
    assert.deepEqual(painted, [{ ne: { x: 366, y: 30 }, isDimmed: false }]);
  } finally {
    unregisterLanterns();
  }
  assert.ok(!listCanvasStyleModuleIds("territory_props").includes("lanterns"));
});

test("Module params: specs per slot, checks against the module, resolved styles and cross-fades", async () => {
  const { BUILTIN_CANVAS_THEMES } = await import("./workbench/canvas/theme/builtinThemes.generated.ts");
  const { applyCanvasThemeCatalog, getCanvasTheme, getCanvasThemeDiagnostics } = await import(
    "./workbench/canvas/theme/themeRegistry.ts"
  );
  const { listModuleParamSpecs, resolveThemeModuleStyles, tripleToHex, hexToTriple } = await import(
    "./workbench/canvas/theme/moduleParams.ts"
  );
  const { listCanvasStyleModuleIds, registerCanvasStyleModule, resolveCardStyle } = await import(
    "./workbench/canvas/theme/styleRegistry.ts"
  );
  const { resolveFrameTheme, sdfStyleInputs, stepFrameTheme } = await import("./workbench/canvas/theme/frameTheme.ts");
  const { BUILTIN_BACKDROP_MODULES } = await import("./sdf/backdropModules.ts");
  const { wb } = await import("./workbench/core/state.ts");

  // 1. Every slot lists its params with the module's own value as the default
  const spec = (slot: Parameters<typeof listModuleParamSpecs>[0], id: string, key: string) =>
    listModuleParamSpecs(slot, id).find((candidate) => candidate.key === key);
  assert.deepEqual(
    listModuleParamSpecs("backdrop3d", "flagstone").map((candidate) => candidate.key),
    ["floor", "horizon", "flagA", "flagB", "joint"],
  );
  assert.equal(spec("backdrop3d", "flagstone", "floor")?.defaultValue, tripleToHex([0.0608, 0.0523, 0.0453]));
  assert.deepEqual(hexToTriple("#FF0033"), [1, 0, 0.2]);
  assert.deepEqual(spec("territory3d", "sandstone", "deckOpacity"), {
    key: "deckOpacity",
    kind: "number",
    label: { zh: "台面不透明度", en: "Deck opacity" },
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.44,
  });
  assert.equal(spec("sculpture3d", "plaster", "roughness")?.defaultValue, 0.62);
  assert.equal(spec("edge", "ribbon", "ribbonWidth")?.max, 16);
  assert.equal(spec("card", "obsidian", "radius")?.defaultValue, 7.5);
  assert.equal(spec("backdrop2d", "dots", "spacing")?.defaultValue, 22);
  assert.deepEqual(listModuleParamSpecs("mesh_family", "plaster"), []);
  assert.deepEqual(listModuleParamSpecs("territory_props", "astrolabe"), []);
  // Every built-in floor chunk reads only its own palette, and no color literal is left in it
  for (const module of BUILTIN_BACKDROP_MODULES) {
    const used = [...module.chunk.glsl.matchAll(/KS_PAL\((\d+)\)/g)].map((match) => Number(match[1]));
    assert.equal(Math.max(...used) + 1, module.palette?.length, `${module.id} palette size`);
    assert.ok(!/vec3\(/.test(module.chunk.glsl), `${module.id} keeps no vec3 literal`);
  }

  // 2. New slots: 2D grid and card presets, plus validated plugin presets
  assert.deepEqual(listCanvasStyleModuleIds("backdrop2d"), ["dots", "lines", "plain"]);
  assert.deepEqual(listCanvasStyleModuleIds("card"), ["obsidian", "outline"]);
  assert.equal(resolveCardStyle("no-such-card").radius, 7.5);
  assert.throws(
    () => registerCanvasStyleModule({ id: "huge", slot: "card", style: { ...resolveCardStyle("obsidian"), radius: 40 } }),
    /radius 0–14/,
  );
  for (const theme of BUILTIN_CANVAS_THEMES) {
    assert.equal(theme.modules.backdrop2d, "dots", `${theme.id} 2D grid`);
    assert.equal(theme.modules.card, "obsidian", `${theme.id} card`);
  }

  // 3. A vault theme's params are checked against its modules
  const dune = {
    ...getCanvasTheme("oasis"),
    id: "dune",
    i18n_key: null,
    source: "vault" as const,
    tokens: { ...getCanvasTheme("oasis").tokens, "motion.transitionSec": "1", "material.accentMix": "0.6" },
    modules: { ...getCanvasTheme("oasis").modules, sculpture3d: "nebula-stone", card: "outline" },
    module_params: {
      backdrop3d: { floor: "#102030", sparkle: 2 },
      territory3d: { deckOpacity: 4, top: 0.5 },
      sculpture3d: { roughness: 0.9 },
      card: { radius: 2 },
    },
  };
  applyCanvasThemeCatalog({ themes: [...BUILTIN_CANVAS_THEMES, dune], diagnostics: [], revision: "params-test" });
  try {
    const checked = getCanvasTheme("dune");
    assert.deepEqual(checked.module_params, {
      backdrop3d: { floor: "#102030" },
      territory3d: { deckOpacity: 1 },
      card: { radius: 2 },
    });
    const messages = getCanvasThemeDiagnostics()
      .filter((diagnostic) => diagnostic.theme_id === "dune")
      .map((diagnostic) => diagnostic.message);
    assert.ok(messages.some((message) => message.includes("no param `sparkle`")), messages.join("\n"));
    assert.ok(messages.some((message) => message.includes("`territory3d.deckOpacity` 4 is outside 0–1")));
    assert.ok(messages.some((message) => message.includes("`territory3d.top` must be a hex color")));
    assert.ok(messages.some((message) => message.includes("params for `sculpture3d` were ignored")));

    const styles = resolveThemeModuleStyles(checked);
    assert.deepEqual(styles.backdropPalette[0], hexToTriple("#102030"));
    assert.deepEqual(styles.backdropPalette[2], [0.058, 0.05, 0.0432], "unset entries keep the module's color");
    assert.equal(styles.slab.deckOpacity, 1);
    assert.equal(styles.card.radius, 2);
    assert.equal(styles.card.bodyAlpha, 0.55, "the rest comes from the `outline` preset");
    assert.equal(resolveThemeModuleStyles(checked), styles, "cached per manifest");

    // 4. Same modules on both sides: the params cross-fade here and both sides carry the blend
    const half = sdfStyleInputs(resolveFrameTheme("dune", "oasis", 0.5)).styles;
    assert.equal(half.slab, half.prevSlab);
    assert.ok(half.slab!.deckOpacity > 0.5 && half.slab!.deckOpacity < 1);
    assert.equal(half.backdropPalette, half.prevBackdropPalette);
    assert.ok(half.accentMix! > 0.38 && half.accentMix! < 0.6);
    const midFrame = resolveFrameTheme("dune", "oasis", 0.5);
    assert.ok(midFrame.cardStyle.radius > 2 && midFrame.cardStyle.radius < 7.5);
    assert.equal(midFrame.number("motion.transitionSec"), (0.44 + 1) / 2);

    // 5. A switch lasts the target theme's `motion.transitionSec`
    stepFrameTheme("oasis", 0.016);
    wb.themeTransitionMix = 1;
    stepFrameTheme("dune", 0.05);
    for (let i = 0; i < 9; i++) stepFrameTheme("dune", 0.05);
    assert.ok(Math.abs(wb.themeTransitionMix - 0.5) < 1e-9, `half of 1 s: ${wb.themeTransitionMix}`);
  } finally {
    applyCanvasThemeCatalog({ themes: BUILTIN_CANVAS_THEMES, diagnostics: [], revision: "builtin-restore" });
    stepFrameTheme("cosmos", 0.016);
    wb.themeTransitionMix = 1;
  }
});

test("Built-in Headless MCP Server, Lightweight Background Mode (headless_mcp), and System Tray Management & Wake Menu", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const {
    createInitialSystemTrayRuntimeState,
    stepSystemTrayRuntimeState,
  } = await import("./index.ts");

  // 1. Verify System Tray & Lightweight Mode state machine transitions
  let trayState = createInitialSystemTrayRuntimeState("workbench", "proj-2025-venture");
  assert.equal(trayState.runtimeMode, "workbench");
  assert.equal(trayState.gpuRenderingSuspended, false);
  assert.equal(trayState.workbenchWindowVisible, true);

  trayState = stepSystemTrayRuntimeState(trayState, { type: "enter_lightweight_mcp" });
  assert.equal(trayState.runtimeMode, "headless_mcp");
  assert.equal(trayState.gpuRenderingSuspended, true);
  assert.equal(trayState.workbenchWindowVisible, false);
  assert.equal(trayState.desktopShellReleased, true);

  trayState = stepSystemTrayRuntimeState(trayState, {
    type: "record_mcp_call",
    tool: "keystave_invalidate",
    agent: "mcp:cursor",
  });
  assert.equal(trayState.mcpCallCount, 2);
  assert.equal(trayState.lastMcpTool, "keystave_invalidate");
  assert.equal(trayState.lastMcpAgent, "mcp:cursor");

  trayState = stepSystemTrayRuntimeState(trayState, {
    type: "switch_project",
    projectId: "proj-chronos-novel",
  });
  assert.equal(trayState.activeProjectId, "proj-chronos-novel");

  // Default MCP project scope is "all" (agent can choose any project), and tray status display is hidden ("none" / false)
  assert.equal(trayState.mcpProjectScope, "all");
  assert.equal(trayState.trayIconStatusMode, "none");
  assert.equal(trayState.trayMenuShowStatus, false);

  trayState = stepSystemTrayRuntimeState(trayState, {
    type: "set_mcp_project_scope",
    scope: "proj-2025-venture",
  });
  assert.equal(trayState.mcpProjectScope, "proj-2025-venture");
  assert.equal(trayState.activeProjectId, "proj-2025-venture");

  trayState = stepSystemTrayRuntimeState(trayState, {
    type: "set_mcp_project_scope",
    scope: "all",
  });
  assert.equal(trayState.mcpProjectScope, "all");

  trayState = stepSystemTrayRuntimeState(trayState, {
    type: "configure_tray_display",
    iconStatusMode: "mcp_calls",
    menuShowStatus: true,
  });
  assert.equal(trayState.trayIconStatusMode, "mcp_calls");
  assert.equal(trayState.trayMenuShowStatus, true);

  trayState = stepSystemTrayRuntimeState(trayState, { type: "wake_workbench" });
  assert.equal(trayState.runtimeMode, "workbench");
  assert.equal(trayState.gpuRenderingSuspended, false);
  assert.equal(trayState.workbenchWindowVisible, true);
  assert.equal(trayState.desktopShellReleased, false);

  // 2. Snapshot sync tracks lightweight mode without redundant in-window tray or lightweight HUD chrome
  const lwTrayState = stepSystemTrayRuntimeState(createInitialSystemTrayRuntimeState(), {
    type: "sync_from_snapshot",
    tray: {
      tray_icon_visible: true,
      runtime_mode: "headless_mcp",
      window_visible: false,
      desktop_shell_released: true,
      close_to_tray_enabled: true,
      mcp_project_scope: "all",
      tray_icon_status_mode: "none",
      tray_menu_show_status: false,
      gpu_rendering_suspended: true,
      builtin_mcp_active: true,
      builtin_mcp_stdio_cmd: "keystave mcp",
      builtin_mcp_http_endpoint: "http://127.0.0.1:4319/api/mcp",
      mcp_call_count: 2,
      last_mcp_tool: "keystave_upsert",
      last_mcp_agent: "mcp:tray-test",
    },
  });
  assert.equal(isLightweightMcpMode(lwTrayState), true);
  assert.ok(!INDEX_HTML.includes('id="ks-system-tray-btn"'));
  assert.ok(!INDEX_HTML.includes('id="ks-lightweight-mcp-hud"'));
  const workspaceOverlaysMarkup = readFileSync(
    new URL("./workbench/ui/WorkspaceOverlaysIsland.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(!INDEX_HTML.includes('id="lightweight-wake-workbench-btn"'));
  assert.ok(!workspaceOverlaysMarkup.includes('id="lightweight-wake-workbench-btn"'));

  const wbTrayState = stepSystemTrayRuntimeState(lwTrayState, {
    type: "sync_from_snapshot",
    tray: {
      tray_icon_visible: true,
      runtime_mode: "workbench",
      window_visible: true,
      desktop_shell_released: false,
      close_to_tray_enabled: true,
      mcp_project_scope: "all",
      tray_icon_status_mode: "none",
      tray_menu_show_status: false,
      gpu_rendering_suspended: false,
      builtin_mcp_active: true,
      builtin_mcp_stdio_cmd: "keystave mcp",
      builtin_mcp_http_endpoint: "http://127.0.0.1:4319/api/mcp",
      mcp_call_count: 2,
      last_mcp_tool: "keystave_upsert",
      last_mcp_agent: "mcp:tray-test",
    },
  });
  assert.equal(isLightweightMcpMode(wbTrayState), false);
  const settingsMcpIslandMarkup = readFileSync(
    new URL("./workbench/ui/SettingsMcpIsland.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(settingsMcpIslandMarkup.includes('id="settings-mcp-runtime-strip"'));

  // 3. Verify index.html + native OS tray-icon integration
  const srcDir = path.dirname(new URL(import.meta.url).pathname);
  const indexHtml = fs.readFileSync(path.resolve(srcDir, "../index.html"), "utf8");
  const shellRs = fs.readFileSync(path.resolve(srcDir, "../src-tauri/src/desktop_shell.rs"), "utf8");
  assert.ok(shellRs.includes("TrayIconBuilder::with_id(TRAY_ID)"), "desktop shell must mount a real OS system tray icon");
  assert.ok(shellRs.includes("fn release_to_tray") && shellRs.includes("window.destroy()"), "lightweight mode must destroy the window + webview");
  assert.ok(shellRs.includes("fn wake_or_mount"), "desktop shell must remount the window when waking from the tray");
  assert.match(shellRs, /\.menu\(menu_with_checked_quit\)[\s\S]*?CHECKED_QUIT_ID[\s\S]*?quit_after_save\(app, 0\)/,
    "macOS Quit must reach the editor flush before native termination");
  assert.match(shellRs, /CHECKED_QUIT_ID,[\s\S]*?Some\("Cmd\+Q"\)/);
  assert.ok(shellRs.includes("api.prevent_exit()"), "destroying the last window must not quit the tray app");
  assert.ok(!indexHtml.includes('id="ks-system-tray-btn"'), "index.html topbar must not include redundant in-window tray button");
  assert.ok(!indexHtml.includes('id="ks-lightweight-mcp-hud"'), "native Tauri destroys the window in lightweight mode; no in-webview lightweight HUD card");
  for (const requiredId of [
    'id="top-reveal-project-btn"',
    'id="ks-empty-workspace-overlay"',
    'id="sidebar-panel-docs"',
  ]) {
    assert.ok(indexHtml.includes(requiredId), `index.html missing ${requiredId}`);
  }
  const sidebarDocsForMenu = readFileSync(
    new URL("./workbench/ui/SidebarDocsIsland.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(
    !indexHtml.includes('id="ks-tree-context-menu"'),
    "PIT-02: #ks-tree-context-menu lives only in SidebarDocsIsland.tsx",
  );
  assert.ok(sidebarDocsForMenu.includes('id="ks-tree-context-menu"'));
  const settingsDialogForMcp = readFileSync(
    new URL("./workbench/ui/SettingsDialog.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(!indexHtml.includes('id="settings-mcp-pane"'), "PIT-02: #settings-mcp-pane lives only in SettingsDialog.tsx");
  assert.ok(settingsDialogForMcp.includes('id="settings-mcp-pane"'));
  for (const islandId of [
    'id="settings-mcp-runtime-strip"',
    'id="settings-enter-lightweight-btn"',
    'id="settings-tray-config-group"',
    'id="settings-mcp-scope-select"',
    'id="settings-tray-badge-mode-select"',
    'id="settings-tray-menu-status-select"',
  ]) {
    assert.ok(
      !indexHtml.includes(islandId),
      `Single markup source (PIT-02): ${islandId} lives only in SettingsMcpIsland.tsx`,
    );
    assert.ok(settingsMcpIslandMarkup.includes(islandId), `SettingsMcpIsland.tsx missing ${islandId}`);
  }
  assert.equal(
    indexHtml.includes('id="create-project-modal"'),
    false,
    "CreateProjectDialog migrated to React Base UI (PIT-02 single markup source)",
  );
  assert.equal(
    indexHtml.includes('id="relocate-project-modal"'),
    false,
    "RelocateProjectDialog migrated to React Base UI (PIT-02 single markup source)",
  );
  assert.equal(indexHtml.includes('id="new-proj-mode-hint-bar"'), false);
  assert.equal(indexHtml.includes('id="new-proj-id"'), false);
  assert.equal(indexHtml.includes('id="new-proj-git-exclude-row"'), false);
  assert.equal(indexHtml.includes('id="new-proj-git-exclude-cb"'), false);
  assert.equal(indexHtml.includes('id="ai-convert-sources-btn"'), false);
  assert.equal(indexHtml.includes('id="export-project-modal"'), false);
  assert.equal(indexHtml.includes('id="top-export-project-btn"'), false);
  assert.equal(indexHtml.includes('id="top-copy-summary-btn"'), false);
  assert.ok(indexHtml.includes('data-i18n="top.revealFolderBtn">在 Finder 中打开</span>'));
});

test("Humanistic & Universal Domain Scenarios: 4 theme tabs, 7 focused scenario cards, sharp Chinese semantic tags, and custom tag derivation", () => {
  // 1. Verify the 7 core scenarios across 4 theme tabs and their sharp 5-layer Chinese semantic tag chains
  assert.equal(HUMANISTIC_PROJECT_MODES.length, 7);
  assert.deepEqual(
    HUMANISTIC_PROJECT_MODES.map((m) => m.modeId),
    [
      "universal_core",
      "adr_architect",
      "venture_decision",
      "research_inquiry",
      "decision_os",
      "knowledge_inquiry",
      "narrative_engine",
    ],
  );
  assert.deepEqual(HUMANISTIC_PROJECT_MODES[0].tagsZh, ["记录", "剖析", "灵感", "定夺", "准则"]);
  assert.deepEqual(HUMANISTIC_PROJECT_MODES[1].tagsZh, ["现象", "根因", "排查", "决议", "规范"]);
  assert.deepEqual(HUMANISTIC_PROJECT_MODES[2].tagsZh, ["局势", "推演", "变数", "拍板", "纪律"]);
  assert.deepEqual(HUMANISTIC_PROJECT_MODES[3].tagsZh, ["线索", "推论", "疑点", "定论", "模型"]);
  assert.deepEqual(HUMANISTIC_PROJECT_MODES[4].tagsZh, ["痛点", "盲区", "实验", "验证", "内化"]);
  assert.deepEqual(HUMANISTIC_PROJECT_MODES[5].tagsZh, ["摘录", "思辨", "存疑", "新解", "通识"]);
  assert.deepEqual(HUMANISTIC_PROJECT_MODES[6].tagsZh, ["设定", "伏笔", "脑洞", "名场面", "法则"]);

  assert.deepEqual(HUMANISTIC_PROJECT_MODES[0].tagsEn, ["Fact", "Note", "Idea", "Decision", "Principle"]);
  assert.deepEqual(HUMANISTIC_PROJECT_MODES[1].tagsEn, ["Incident", "Cause", "Probe", "Decision", "Rule"]);
  assert.deepEqual(HUMANISTIC_PROJECT_MODES[2].tagsEn, ["Signal", "Thesis", "Risk", "Call", "Discipline"]);
  assert.deepEqual(HUMANISTIC_PROJECT_MODES[3].tagsEn, ["Clue", "Claim", "Doubt", "Verdict", "Model"]);
  assert.deepEqual(HUMANISTIC_PROJECT_MODES[4].tagsEn, ["Pain", "Blindspot", "Trial", "Outcome", "Habit"]);
  assert.deepEqual(HUMANISTIC_PROJECT_MODES[5].tagsEn, ["Excerpt", "Insight", "Doubt", "Thesis", "Wisdom"]);
  assert.deepEqual(HUMANISTIC_PROJECT_MODES[6].tagsEn, ["Canon", "Clue", "Draft", "Scene", "Theme"]);

  for (const preset of HUMANISTIC_PROJECT_MODES) {
    assert.equal(preset.tagsEn.length, 5, `expected 5 English tags for ${preset.modeId}`);
    for (const field of [
      preset.sampleNameZh,
      preset.sampleNameEn,
      preset.sampleSlug,
      preset.sampleDescZh,
      preset.sampleDescEn,
    ]) {
      assert.equal(/\b20\d{2}\b/.test(field), false, `timeless sample field must not embed year: ${field}`);
    }
  }

  // 2. Verify ProjectDialogs.tsx defines the 4 theme tabs in order and timeless defaults (no 4-digit years)
  const projectDialogsSrc = readFileSync(
    new URL("./workbench/ui/ProjectDialogs.tsx", import.meta.url),
    "utf8",
  );
  const tabsInOrder = [...projectDialogsSrc.matchAll(/\{\s*id:\s*"(universal|strategy|humanistic|creative)"/g)].map(
    (m) => m[1],
  );
  assert.deepEqual(tabsInOrder, ["universal", "strategy", "humanistic", "creative"]);
  assert.equal(
    /\b20\d{2}\b/.test(projectDialogsSrc),
    false,
    "CreateProjectDialog must not hardcode a 4-digit year",
  );

  // Verify I18N tags match HUMANISTIC_PROJECT_MODES across all 7 scenarios
  for (const preset of HUMANISTIC_PROJECT_MODES) {
    assert.ok(I18N.zh[preset.titleKey], `missing zh title ${preset.titleKey}`);
    assert.ok(I18N.en[preset.titleKey], `missing en title ${preset.titleKey}`);
    assert.ok(I18N.zh[preset.descKey], `missing zh desc ${preset.descKey}`);
    assert.ok(I18N.en[preset.descKey], `missing en desc ${preset.descKey}`);
  }

  assert.equal(switchCreateProjectThemeTab("universal", false), "universal");
  assert.equal(switchCreateProjectThemeTab("strategy", false), "strategy");
  assert.equal(switchCreateProjectThemeTab("humanistic", false), "humanistic");
  assert.equal(switchCreateProjectThemeTab("creative", false), "creative");

  const universalPreset = applyCreateProjectModeSelection("universal_core", false);
  assert.equal(universalPreset.modeId, "universal_core");
  assert.equal(universalPreset.themeTab, "universal");
  assert.equal(universalPreset.sampleSlug, "proj-personal-vault");

  const adrPreset = applyCreateProjectModeSelection("adr_architect", false);
  assert.equal(adrPreset.modeId, "adr_architect");
  assert.equal(adrPreset.themeTab, "strategy");
  assert.equal(adrPreset.sampleSlug, "proj-system-architecture");

  const venturePreset = applyCreateProjectModeSelection("venture_decision", false);
  assert.equal(venturePreset.modeId, "venture_decision");
  assert.equal(venturePreset.themeTab, "strategy");

  const researchPreset = applyCreateProjectModeSelection("research_inquiry", false);
  assert.equal(researchPreset.modeId, "research_inquiry");
  assert.equal(researchPreset.themeTab, "humanistic");

  const inquiryPreset = applyCreateProjectModeSelection("knowledge_inquiry", false);
  assert.equal(inquiryPreset.modeId, "knowledge_inquiry");
  assert.equal(inquiryPreset.themeTab, "creative");

  // 3. Verify resolveChineseNodeTypeLabel maps both Chinese and English tags per scenario
  assert.equal(resolveChineseNodeTypeLabel("fact", "universal_core"), "记录");
  assert.equal(resolveChineseNodeTypeLabel("note", "universal_core"), "剖析");
  assert.equal(resolveChineseNodeTypeLabel("idea", "universal_core"), "灵感");
  assert.equal(resolveChineseNodeTypeLabel("decision", "universal_core"), "定夺");
  assert.equal(resolveChineseNodeTypeLabel("principle", "universal_core"), "准则");

  assert.equal(resolveChineseNodeTypeLabel("incident", "adr_architect"), "现象");
  assert.equal(resolveChineseNodeTypeLabel("hypothesis", "adr_architect"), "根因");
  assert.equal(resolveChineseNodeTypeLabel("workaround", "adr_architect"), "权宜");
  assert.equal(resolveChineseNodeTypeLabel("milestone", "adr_architect"), "修复");
  assert.equal(resolveChineseNodeTypeLabel("guideline", "adr_architect"), "红线");

  assert.equal(resolveChineseNodeTypeLabel("fact", "decision_os"), "痛点");
  assert.equal(resolveChineseNodeTypeLabel("note", "decision_os"), "觉察");
  assert.equal(resolveChineseNodeTypeLabel("option", "decision_os"), "实验");
  assert.equal(resolveChineseNodeTypeLabel("outcome", "decision_os"), "验证");
  assert.equal(resolveChineseNodeTypeLabel("principle", "decision_os"), "心法");

  assert.equal(resolveChineseNodeTypeLabel("fact", "venture_decision"), "局势");
  assert.equal(resolveChineseNodeTypeLabel("note", "venture_decision"), "推演");
  assert.equal(resolveChineseNodeTypeLabel("decision", "venture_decision"), "拍板");
  assert.equal(resolveChineseNodeTypeLabel("principle", "venture_decision"), "纪律");

  assert.equal(resolveChineseNodeTypeLabel("fact", "research_inquiry"), "线索");
  assert.equal(resolveChineseNodeTypeLabel("note", "research_inquiry"), "推论");
  assert.equal(resolveChineseNodeTypeLabel("decision", "research_inquiry"), "定论");
  assert.equal(resolveChineseNodeTypeLabel("principle", "research_inquiry"), "模型");

  assert.equal(resolveChineseNodeTypeLabel("fact", "knowledge_inquiry"), "摘录");
  assert.equal(resolveChineseNodeTypeLabel("note", "knowledge_inquiry"), "思辨");
  assert.equal(resolveChineseNodeTypeLabel("decision", "knowledge_inquiry"), "新解");
  assert.equal(resolveChineseNodeTypeLabel("principle", "knowledge_inquiry"), "通识");

  assert.equal(resolveChineseNodeTypeLabel("canon", "narrative_engine"), "设定");
  assert.equal(resolveChineseNodeTypeLabel("clue", "narrative_engine"), "伏笔");
  assert.equal(resolveChineseNodeTypeLabel("scene", "narrative_engine"), "名场面");
  assert.equal(resolveChineseNodeTypeLabel("theme", "narrative_engine"), "法则");

  // Direct Chinese tags and custom tags are preserved verbatim
  assert.equal(resolveChineseNodeTypeLabel("口述", "universal_core"), "口述");
  assert.equal(resolveChineseNodeTypeLabel("体检", "universal_core"), "体检");

  // 4. Verify CodeMirror 6 Live-Preview scanner tokenizes mode tags, custom [自定义词] tags (as unclassified), GFM task lists (skipped), and @[Spaced Entity]
  setActiveEditorDomainMode("research_inquiry");
  const cnTokens = scanKeystaveLineTokens("- [史料] #f-201 @2026-06-18 @[New York] 老屋夏夜的长谈", 0);
  const nodeTypeTok = cnTokens.find((t) => t.kind === "node_type");
  assert.ok(nodeTypeTok, "Chinese semantic tag [史料] must be tokenized as node_type");
  assert.equal(nodeTypeTok?.label, "线索");
  assert.equal(cnTokens.find((t) => t.kind === "entity_tag")?.label, "@New York");
  assert.deepEqual(scanKeystaveLineTokens("- [x] #not-a-node GFM task item", 0), []);

  // 5. Verify English UI mode (`lang = "en"`) renders English node labels instead of Chinese (`痛点` / `记录`)
  assert.equal(resolveEnglishNodeTypeLabel("fact", "decision_os"), "Fact");
  assert.equal(resolveEnglishNodeTypeLabel("turning_point", "universal_core"), "Turning Point");
  assert.equal(resolveEnglishNodeTypeLabel("痛点", "decision_os"), "Ground Truth");
  assert.equal(resolveEnglishNodeTypeLabel("记录", "universal_core"), "Record");
  assert.equal(resolveEnglishNodeTypeLabel("体检", "universal_core"), "体检");
  assert.equal(resolveNodeTypeLabel("fact", "decision_os", "en"), "Fact");
  assert.equal(resolveNodeTypeLabel("fact", "decision_os", "zh"), "痛点");

  setActiveEditorDomainMode("decision_os");
  setActiveEditorLang("en");
  const enFactTokens = scanKeystaveLineTokens("- [fact] #f-101 @2026-06-18 Initial observation", 0);
  assert.equal(enFactTokens.find((t) => t.kind === "node_type")?.label, "Fact");
  const enZhTagTokens = scanKeystaveLineTokens("- [痛点] #f-102 @2026-06-18 Behavioral friction", 0);
  assert.equal(enZhTagTokens.find((t) => t.kind === "node_type")?.label, "Ground Truth");
  setActiveEditorLang("zh");
  setActiveEditorDomainMode("research_inquiry");
  assert.equal(nodeTypeTok?.subkind, "evidence");

  const customTokens = scanKeystaveLineTokens("- [体检] #body-01 @2026-07-01 @自己 年度体检指标复盘", 0);
  const customTok = customTokens.find((t) => t.kind === "node_type");
  assert.ok(customTok, "Custom tag [体检] followed by #id must be tokenized as node_type");
  assert.equal(customTok?.label, "体检");
  assert.equal(customTok?.subkind, "unclassified");

  const customPrincipleTokens = scanKeystaveLineTokens("- [养生铁律] #rule-01 晚上11点前必须入睡", 0);
  const customPrincipleTok = customPrincipleTokens.find((t) => t.kind === "node_type");
  assert.equal(customPrincipleTok?.label, "养生铁律");
  assert.equal(customPrincipleTok?.subkind, "unclassified", "undeclared tag must never guess class by substring");

  const enMappedTokens = scanKeystaveLineTokens("- [decision] #d-202 @2026-06-20 @母亲 核实族谱迁徙年份", 0);
  const enMappedTok = enMappedTokens.find((t) => t.kind === "node_type");
  assert.equal(enMappedTok?.label, "定论");
  assert.equal(enMappedTok?.subkind, "decision");
  setActiveEditorDomainMode("universal_core");

  const cnDoc = [
    "# 个人万象与家族纪事",
    "- [口述] #f-201 @2026-06-18 @外婆 老屋夏夜的长谈",
    "  -> causes: #d-202",
    "- [体检] #d-202 @2026-06-20 @自己 体检指标复查",
  ].join("\n");
  assert.equal(extractNodeIdAtCursorLine(cnDoc, 2), "#f-201");
  assert.equal(extractNodeIdAtCursorLine(cnDoc, 3), "#f-201");
  assert.equal(extractNodeIdAtCursorLine(cnDoc, 4), "#d-202");

  // 5. Verify nested `sources/` Explorer tree model, empty folders, cycle-safe move validation, nested citations, and summary builder
  const sampleSources = [
    { id: "zeta", rel_path: "sources/zeta.md", kind: "source" as const, title: "Zeta Root" },
    { id: "alpha", rel_path: "sources/interviews/2026/alpha.markdown", kind: "source" as const, title: "Alpha Interview" },
    { id: "beta", rel_path: "sources/interviews/beta.txt", kind: "source" as const, title: "Beta Raw Log" },
  ];
  const sampleSourceDirs = [
    "sources/empty-drafts",
    "sources/interviews",
    "sources/interviews/2026",
  ];
  // Default empty whitelist keeps all nested subfolders collapsed so opening a large repo stays clean
  const treeDefaultCollapsed = buildNestedSourceTree(sampleSources, sampleSourceDirs);
  // Root level sorts folders (`empty-drafts`, `interviews`) strictly before root file (`zeta.md`)
  assert.deepEqual(
    treeDefaultCollapsed.map((n) => (n.kind === "folder" ? `dir:${n.subDir}:${n.fileCount}` : `file:${n.entry.rel_path}`)),
    ["dir:empty-drafts:0", "dir:interviews:2", "file:sources/zeta.md"],
  );
  const flatDefaultCollapsed = flattenVisibleSourceTree(treeDefaultCollapsed);
  assert.deepEqual(
    flatDefaultCollapsed.map((r) => (r.kind === "folder" ? r.relDir : r.entry.rel_path)),
    ["sources/empty-drafts", "sources/interviews", "sources/zeta.md"],
  );

  // Expanding `interviews` and `interviews/2026` via the whitelist reveals nested children
  const treeExpanded = buildNestedSourceTree(
    sampleSources,
    sampleSourceDirs,
    new Set(["interviews", "interviews/2026"]),
  );
  const flatExpanded = flattenVisibleSourceTree(treeExpanded);
  assert.deepEqual(
    flatExpanded.map((r) => (r.kind === "folder" ? `[${r.depth}]${r.relDir}/` : `[${r.depth}]${r.entry.rel_path}`)),
    [
      "[1]sources/empty-drafts/",
      "[1]sources/interviews/",
      "[2]sources/interviews/2026/",
      "[3]sources/interviews/2026/alpha.markdown",
      "[2]sources/interviews/beta.txt",
      "[1]sources/zeta.md",
    ],
  );

  // Auto-expanding ancestor subfolders for an active nested source note
  assert.deepEqual(
    collectAncestorSourceDirs("sources/interviews/2026/alpha.markdown"),
    ["interviews", "interviews/2026"],
  );

  // Drag-and-drop move validation prevents cycles (`interviews` -> `interviews/2026`) and no-ops
  assert.equal(canMoveSourceEntryToDir("sources/interviews", true, "interviews"), false);
  assert.equal(canMoveSourceEntryToDir("sources/interviews", true, "interviews/2026"), false);
  assert.equal(canMoveSourceEntryToDir("sources/interviews", true, "empty-drafts"), true);
  assert.equal(canMoveSourceEntryToDir("sources/interviews/beta.txt", false, "interviews"), false);
  assert.equal(canMoveSourceEntryToDir("sources/interviews/beta.txt", false, "interviews/2026"), true);
  assert.equal(canMoveSourceEntryToDir("cases/01-kickoff.md", false, "interviews"), false);

  // Inline tree creation / rename validation
  assert.deepEqual(validateInlineTreeEntryName("meeting-notes", "new_note"), {
    ok: true,
    normalizedName: "meeting-notes.md",
  });
  assert.deepEqual(validateInlineTreeEntryName("raw-log.txt", "new_note"), {
    ok: true,
    normalizedName: "raw-log.txt",
  });
  assert.equal(validateInlineTreeEntryName("../escape", "new_folder").ok, false);
  assert.equal(validateInlineTreeEntryName(".keystave", "new_folder").ok, false);

  // Nested `.markdown` and `.txt` `@source:` citations parse and tokenize cleanly
  const nestedCitation = parseSourceCitationSpec(
    '- @source: sources/interviews/2026/alpha.markdown#L12-L28 "Alpha CTO"',
  );
  assert.deepEqual(nestedCitation, {
    relPath: "sources/interviews/2026/alpha.markdown",
    startLine: 12,
    endLine: 28,
    label: "Alpha CTO (L12-28)",
  });
  const txtCitationTokens = scanKeystaveLineTokens(
    '  - @source: sources/interviews/beta.txt#L3-L9 "Raw Log"',
    0,
  );
  assert.ok(txtCitationTokens.some((tok) => tok.kind === "source_ref"));
});

test("Docs tab header overflow scroll, AI convert BYOK guard + popover confirm, case sky-blue key color, and entity-selected node focus z-layer elevation", () => {
  const hud = INDEX_HTML;

  // 1. 1st sidebar tab (`docs`) top bar uses a single `.sidebar-section-header` horizontal scroll container (no nested scroll container, owned by SidebarDocsIsland.tsx)
  const sidebarDocsHeaderMarkup = readFileSync(
    new URL("./workbench/ui/SidebarDocsIsland.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(
    sidebarDocsHeaderMarkup.includes('className="sidebar-section-header"') &&
      sidebarDocsHeaderMarkup.includes('data-overflow-x="scroll-hidden"') &&
      sidebarDocsHeaderMarkup.includes('<span className="ks-sidebar-action-group">'),
    "Sidebar section header must be the single horizontal scroll container without nested overflow",
  );

  // Verify `computeHorizontalWheelTranslation` leaves native horizontal trackpad swipes (`deltaX`) untouched (0 jitter)
  const nativeTrackpadSwipe = computeHorizontalWheelTranslation(18, 2, 40, 360, 220);
  assert.equal(
    nativeTrackpadSwipe.shouldTranslate,
    false,
    "Native horizontal trackpad deltaX must not be hijacked by JS preventDefault/scrollLeft",
  );
  const verticalMouseWheel = computeHorizontalWheelTranslation(0, 24, 40, 360, 220);
  assert.equal(verticalMouseWheel.shouldTranslate, true);
  assert.equal(verticalMouseWheel.nextScrollLeft, 64);

  // Verify `computeSnapshotUiDigest` ignores volatile `latest_frame.frame_time_micros` so 2s polling skips full DOM re-render
  const baseSnap = {
    active_project_id: "proj-atlas-growth",
    active_dimension: "3d" as const,
    active_theme_id: "cosmos",
    active_branch_id: "main",
    show_what_if_overlay: false,
    scrubber_timestamp: null,
    highlighted_entity: null,
    active_file_path: "cases/2025-w-partnership.md",
    active_file_content: "# Partnership",
    vault_files: [{ rel_path: "cases/2025-w-partnership.md", id: "2025-w-partnership", kind: "case", title: "Partnership" }],
    entity_names: ["W女士"],
    latest_frame: {
      frame_time_micros: 1850,
      node_count: 5,
      edge_count: 4,
      active_visible_nodes_at_scrubber: 5,
      restored_falsified_nodes_at_scrubber: 0,
    },
  };
  const pollSnapDifferentMicros = {
    ...baseSnap,
    latest_frame: { ...baseSnap.latest_frame, frame_time_micros: 2490 },
  };
  assert.equal(
    computeSnapshotUiDigest(baseSnap),
    computeSnapshotUiDigest(pollSnapDifferentMicros),
    "Unchanged 2-second snapshot_state polls must produce identical UI digest to avoid DOM re-render jitter",
  );
  const mutatedSnap = {
    ...baseSnap,
    highlighted_entity: "W女士",
  };
  assert.notEqual(computeSnapshotUiDigest(baseSnap), computeSnapshotUiDigest(mutatedSnap));

  // 2. Empty-workspace onboarding overlay (`#ks-empty-workspace-overlay`) and React-portaled Explorer context menu (`#ks-tree-context-menu`)
  const workspaceOverlaysForEmpty = readFileSync(
    new URL("./workbench/ui/WorkspaceOverlaysIsland.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(
    hud.includes('id="ks-empty-workspace-overlay"') &&
      !hud.includes('id="empty-workspace-open-btn"') &&
      workspaceOverlaysForEmpty.includes('id="empty-workspace-open-btn"'),
    "HUD mounts #ks-empty-workspace-overlay container while WorkspaceOverlaysIsland owns #empty-workspace-open-btn (PIT-02)",
  );
  const sidebarDocsCtxMarkup = readFileSync(
    new URL("./workbench/ui/SidebarDocsIsland.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(
    !hud.includes('id="ks-tree-context-menu"') &&
      sidebarDocsCtxMarkup.includes('id="ks-tree-context-menu"') &&
      sidebarDocsCtxMarkup.includes('role="menu"'),
    "SidebarDocsIsland must own #ks-tree-context-menu for nested Explorer right-click actions (PIT-02)",
  );

  // 3. Entity spotlighting keeps nodes in clean rest-state cards (no bulk peek expansion) while
  // preserving z-layer elevation (`computeNodeCanvasLayerRank`) above dimmed background nodes.
  assert.equal(
    shouldExpandNodeDetailCard({
      isSelectable: true,
      isHovered: false,
      isSelected: false,
      isShiftPinned: false,
      isHighlightedEntity: true,
    }),
    false,
  );
  const unselectedEntityExpandedRank = computeNodeCanvasLayerRank({
    isSelectable: true,
    expandMix: 1.0,
    isHighlightedEntity: true,
    isSelected: false,
    isFocused: false,
    isHovered: false,
    spotMix: 0.0,
  });
  const clickedFocusedNodeRank = computeNodeCanvasLayerRank({
    isSelectable: true,
    expandMix: 1.0,
    isHighlightedEntity: true,
    isSelected: true,
    isFocused: true,
    isHovered: false,
    spotMix: 1.0,
  });
  const selectedSecondaryNodeRank = computeNodeCanvasLayerRank({
    isSelectable: true,
    expandMix: 1.0,
    isHighlightedEntity: true,
    isSelected: true,
    isFocused: false,
    isHovered: false,
    spotMix: 1.0,
  });
  const hoveredNodeRank = computeNodeCanvasLayerRank({
    isSelectable: true,
    expandMix: 1.0,
    isHighlightedEntity: true,
    isSelected: false,
    isFocused: false,
    isHovered: true,
    spotMix: 0.5,
  });
  const collapsedBackgroundNodeRank = computeNodeCanvasLayerRank({
    isSelectable: true,
    expandMix: 0.0,
    isHighlightedEntity: false,
    isSelected: false,
    isFocused: false,
    isHovered: false,
    spotMix: 0.0,
  });

  assert.ok(
    clickedFocusedNodeRank > selectedSecondaryNodeRank,
    "Primary focused node must rank above secondary selected nodes",
  );
  assert.ok(
    selectedSecondaryNodeRank > hoveredNodeRank,
    "Selected nodes must rank above hovered unselected nodes",
  );
  assert.ok(
    hoveredNodeRank > unselectedEntityExpandedRank,
    "Hovered node must rank above unselected entity-expanded nodes",
  );
  assert.ok(
    unselectedEntityExpandedRank > collapsedBackgroundNodeRank,
    "Entity-expanded nodes must rank above collapsed background nodes",
  );
});

test("Dev HMR supervisor filters Rust source changes accurately and normalizes CLI flags", async () => {
  const devModuleUrl = new URL("../scripts/dev.mjs", import.meta.url).href;
  const { shouldTriggerRustRebuild, parseDevCliArgs, injectHmrClient, resolveCargoTargetDir } = (await import(devModuleUrl)) as {
    shouldTriggerRustRebuild: (relPath: string) => boolean;
    injectHmrClient: (html: string) => string;
    resolveCargoTargetDir: (opts?: { devHost?: boolean }) => string;
    parseDevCliArgs: (
      rawArgs: string[],
      opts?: { defaultVault?: string; defaultPort?: number; baseCwd?: string },
    ) => {
      watch: boolean;
      rustWatch: boolean;
      runOnce: boolean;
      runMcp: boolean;
      port: number;
      forwardArgs: string[];
    };
  };

  // The dev server injects a same-origin SSE reload client into the live index.html
  const devHtml = injectHmrClient("<html><body><main></main></body>\n</html>\n");
  assert.ok(devHtml.includes('data-ks-dev-hmr="true"'));
  assert.ok(devHtml.includes('new EventSource("/__ks_hmr")'));
  assert.ok(devHtml.endsWith("</script></body>\n</html>\n"));

  // The cfg(dev) host keeps its own target dir so it never evicts the embedded-frontend build
  assert.ok(resolveCargoTargetDir({ devHost: true }).replace(/\\/g, "/").endsWith("/target/dev-host"));
  assert.ok(resolveCargoTargetDir().replace(/\\/g, "/").endsWith("/target"));

  // True Rust / host triggers
  assert.equal(shouldTriggerRustRebuild("apps/desktop/src-tauri/src/main.rs"), true);
  assert.equal(shouldTriggerRustRebuild("crates/keystave-core/src/vault.rs"), true);
  assert.equal(shouldTriggerRustRebuild("crates/keystave-renderer/src/shaders.wgsl"), true);
  assert.equal(shouldTriggerRustRebuild("Cargo.toml"), true);
  assert.equal(shouldTriggerRustRebuild("apps/desktop/src-tauri/tauri.conf.json"), true);

  // Ignored build artifacts, editor swap files, Vault data, and integration tests
  assert.equal(shouldTriggerRustRebuild("target/debug/keystave-desktop-tauri.d"), false);
  assert.equal(shouldTriggerRustRebuild("crates/keystave-core/tests/m1_acceptance.rs"), false);
  assert.equal(shouldTriggerRustRebuild("apps/desktop/dist/workbench-bundle.js"), false);
  assert.equal(shouldTriggerRustRebuild("apps/desktop/src-tauri/src/.main.rs.swp"), false);
  assert.equal(shouldTriggerRustRebuild("apps/desktop/src-tauri/src/main.rs~"), false);
  assert.equal(shouldTriggerRustRebuild("apps/desktop/src-tauri/src/4913"), false);
  assert.equal(shouldTriggerRustRebuild("demo-vault/.keystave/config.toml"), false);

  // CLI argument normalization
  const defaults = parseDevCliArgs([], {
    defaultVault: "/tmp/ks-demo-vault",
    defaultPort: 4319,
    baseCwd: "/workspace/keystave",
  });
  assert.equal(defaults.watch, true);
  assert.equal(defaults.rustWatch, true);
  assert.equal(defaults.port, 4319);
  assert.deepEqual(defaults.forwardArgs, ["--vault", "/tmp/ks-demo-vault", "--port", "4319"]);

  const custom = parseDevCliArgs(
    ["--", "--vault", "./my-vault", "--port", "4410", "--headless-http", "--no-rust-watch"],
    {
      defaultVault: "/tmp/ks-demo-vault",
      defaultPort: 4319,
      baseCwd: "/workspace/keystave",
    },
  );
  assert.equal(custom.watch, true);
  assert.equal(custom.rustWatch, false);
  assert.equal(custom.port, 4410);
  assert.deepEqual(custom.forwardArgs, [
    "--vault",
    "/workspace/keystave/my-vault",
    "--port",
    "4410",
    "--headless-http",
  ]);
});

test("Cargo dev and test profiles disable intra-crate ThinLTO (PIT-45)", async () => {
  const fs = await import("node:fs");
  const cargoTomlPath = new URL("../../../Cargo.toml", import.meta.url);
  const cargoToml = fs.readFileSync(cargoTomlPath, "utf8");

  for (const profileName of ["dev", "test"]) {
    const sectionMatch = cargoToml.match(
      new RegExp(`^\\[profile\\.${profileName}\\]\\r?\\n([\\s\\S]*?)(?=^\\[|$(?![\\s\\S]))`, "m"),
    );
    assert.ok(sectionMatch, `Cargo.toml must define [profile.${profileName}]`);
    const body = sectionMatch[1];
    assert.match(
      body,
      /^\s*lto\s*=\s*"off"\s*$/m,
      `[profile.${profileName}] must set lto = "off" when opt-level >= 1 so incremental rebuilds never emit mismatched .llvm.<hash> ThinLTO symbols`,
    );
  }
});

test("3D node selection keeps unselected nodes visible at the exact same opacity as floating captions", async () => {
  const { compute3DNodeVisualOpacity, encodeSdfNodeOpacityAttribute } = await import(
    "./index.ts"
  );

  // 1. Idle state (no node selected): all active-doc nodes and captions render at 1.0 opacity
  assert.equal(
    compute3DNodeVisualOpacity({
      isOtherDoc: false,
      isSelected: false,
      hasSelection: false,
      hasHighlightedEntity: false,
      spotMix: 1.0,
      expandMix: 0.0,
      temporalPresence: 1.0,
      branchAlphaMultiplier: 1.0,
    }),
    1.0,
  );

  // 2. Selected node remains at 1.0 opacity regardless of spotMix
  assert.equal(
    compute3DNodeVisualOpacity({
      isOtherDoc: false,
      isSelected: true,
      hasSelection: true,
      hasHighlightedEntity: false,
      spotMix: 1.0,
      expandMix: 0.0,
      temporalPresence: 1.0,
      branchAlphaMultiplier: 1.0,
    }),
    1.0,
  );

  // 3. Unselected nodes in active doc smoothly transition from 1.0 -> 0.60 -> 0.20 (matching caption opacity)
  assert.ok(
    Math.abs(
      compute3DNodeVisualOpacity({
        isOtherDoc: false,
        isSelected: false,
        hasSelection: true,
        hasHighlightedEntity: false,
        spotMix: 0.5,
        expandMix: 0.0,
        temporalPresence: 1.0,
        branchAlphaMultiplier: 1.0,
      }) - 0.60,
    ) < 1e-6,
  );
  assert.ok(
    Math.abs(
      compute3DNodeVisualOpacity({
        isOtherDoc: false,
        isSelected: false,
        hasSelection: true,
        hasHighlightedEntity: false,
        spotMix: 0.0,
        expandMix: 0.0,
        temporalPresence: 1.0,
        branchAlphaMultiplier: 1.0,
      }) - 0.20,
    ) < 1e-6,
  );

  // 4. When an @entity thread is highlighted alongside a selection, unselected non-matching nodes match caption 0.12 opacity
  assert.ok(
    Math.abs(
      compute3DNodeVisualOpacity({
        isOtherDoc: false,
        isSelected: false,
        hasSelection: true,
        hasHighlightedEntity: true,
        spotMix: 0.0,
        expandMix: 0.0,
        temporalPresence: 1.0,
        branchAlphaMultiplier: 1.0,
      }) - 0.12,
    ) < 1e-6,
  );

  // 5. Hovering an unselected node (expandMix -> 1.0) smoothly lifts both sculpture and inspection card back to 1.0
  assert.equal(
    compute3DNodeVisualOpacity({
      isOtherDoc: false,
      isSelected: false,
      hasSelection: true,
      hasHighlightedEntity: false,
      spotMix: 0.0,
      expandMix: 1.0,
      temporalPresence: 1.0,
      branchAlphaMultiplier: 1.0,
    }),
    1.0,
  );

  // 6. Non-active document nodes in file-scope mode match caption 0.32 opacity
  assert.ok(
    Math.abs(
      compute3DNodeVisualOpacity({
        isOtherDoc: true,
        isSelected: false,
        hasSelection: true,
        hasHighlightedEntity: false,
        spotMix: 0.0,
        expandMix: 0.0,
        temporalPresence: 1.0,
        branchAlphaMultiplier: 1.0,
      }) - 0.32,
    ) < 1e-6,
  );

  // 7. Temporal scrubber presence and counterfactual branch focus multiply cleanly
  assert.ok(
    Math.abs(
      compute3DNodeVisualOpacity({
        isOtherDoc: false,
        isSelected: false,
        hasSelection: true,
        hasHighlightedEntity: false,
        spotMix: 0.0,
        expandMix: 0.0,
        temporalPresence: 0.5,
        branchAlphaMultiplier: 0.5,
      }) - 0.05,
    ) < 1e-6,
  );

  // 8. SDF shader attribute encoding: unselected active-doc nodes stay non-negative (isDimmedDoc = false)
  //    while non-active-doc nodes encode negative (isDimmedDoc = true) with lossless opacity recovery
  const unselectedAttr = encodeSdfNodeOpacityAttribute({
    opacity: 0.20,
    spotlightMix: 0.0,
    inSpotlight: false,
    isDimmed: false,
  });
  assert.equal(unselectedAttr.resolvedOpacity, 0.20);
  assert.equal(unselectedAttr.encodedExtraX, 0.20);
  assert.ok(unselectedAttr.encodedExtraX >= 0, "unselected active-doc node must not trigger isDimmedDoc");

  const otherDocAttr = encodeSdfNodeOpacityAttribute({
    opacity: 0.32,
    spotlightMix: 0.0,
    inSpotlight: false,
    isDimmed: true,
  });
  assert.equal(otherDocAttr.resolvedOpacity, 0.32);
  assert.ok(otherDocAttr.encodedExtraX < 0, "other-doc node must encode negative for isDimmedDoc");
  const decodedOtherDocOpacity = -otherDocAttr.encodedExtraX - 0.001;
  assert.ok(Math.abs(decodedOtherDocOpacity - 0.32) < 1e-6);
});

test("KEYSTAVE Optima Bold vector wordmark and two-line KEY / STAVE icon bundle stay in sync", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");

  const srcDir = path.dirname(new URL(import.meta.url).pathname);
  const tauriDir = path.resolve(srcDir, "../src-tauri");
  const repoRoot = path.resolve(srcDir, "../../..");

  const indexHtml = INDEX_HTML;
  assert.ok(indexHtml.includes('id="brand-logo"'));
  assert.ok(indexHtml.includes('data-brand-wordmark="optima-flared-humanist"'));
  assert.ok(indexHtml.includes('class="ks-brand-wordmark-svg"'));
  assert.ok(indexHtml.includes('viewBox="0 0 501.5 73.3"'));
  assert.ok(indexHtml.includes('<span class="ks-sr-only">Keystave</span>'));

  const darkWordmarkSvg = fs.readFileSync(
    path.resolve(repoRoot, "assets/brand/keystave-wordmark-dark.svg"),
    "utf8",
  );
  const lightWordmarkSvg = fs.readFileSync(
    path.resolve(repoRoot, "assets/brand/keystave-wordmark-light.svg"),
    "utf8",
  );
  const bannerSvg = fs.readFileSync(
    path.resolve(repoRoot, "assets/brand/keystave-banner.svg"),
    "utf8",
  );
  assert.ok(darkWordmarkSvg.includes('fill="#FAF9F5"'));
  assert.ok(lightWordmarkSvg.includes('fill="#141413"'));
  assert.ok(bannerSvg.includes('viewBox="0 0 1200 184"'));
  assert.ok(bannerSvg.includes('fill="#08080A"'));
  const tagline = `Keystave — ${I18N.en["settings.aboutTagline"]}`;
  const readme = fs.readFileSync(path.resolve(repoRoot, "README.md"), "utf8");
  assert.ok(bannerSvg.includes(`<title>${tagline}</title>`));
  assert.ok(bannerSvg.includes(`aria-label="${tagline}"`));
  assert.ok(readme.includes(`alt="${tagline}"`));

  const pathMatch = darkWordmarkSvg.match(/<path d="([^"]+)"/);
  assert.ok(pathMatch && pathMatch[1].length > 5000, "Optima Bold KEYSTAVE vector path exists");
  assert.ok(lightWordmarkSvg.includes(pathMatch[1]), "Light wordmark shares exact vector path");
  assert.ok(bannerSvg.includes(pathMatch[1]), "README banner shares exact vector path");
  assert.ok(indexHtml.includes(pathMatch[1]), "index.html embeds exact vector path");

  const tauriConf = JSON.parse(
    fs.readFileSync(path.resolve(tauriDir, "tauri.conf.json"), "utf8"),
  ) as {
    productName?: string;
    mainBinaryName?: string;
    bundle?: { icon?: string[]; resources?: Record<string, string> };
  };
  assert.equal(tauriConf.productName, "Keystave");
  assert.equal(tauriConf.mainBinaryName, "Keystave");
  const configuredIcons = tauriConf.bundle?.icon ?? [];
  assert.ok(configuredIcons.length >= 7, "tauri.conf.json declares cross-platform bundle icons");
  assert.equal(tauriConf.bundle?.resources?.["icons/Assets.car"], "Assets.car");
  for (const relIcon of [...configuredIcons, "icons/icon.svg", "icons/Assets.car"]) {
    const absIcon = path.resolve(tauriDir, relIcon);
    assert.ok(fs.existsSync(absIcon), `Expected icon asset to exist: ${relIcon}`);
    assert.ok(fs.statSync(absIcon).size > 256, `Expected non-empty icon asset: ${relIcon}`);
  }

  // Verify Apple Icon Composer source document (`Keystave.icon`) & macOS Info.plist
  const iconComposerJson = JSON.parse(
    fs.readFileSync(path.resolve(tauriDir, "icons/Keystave.icon/icon.json"), "utf8"),
  ) as { groups?: Array<{ layers?: Array<{ "image-name"?: string }> }> };
  assert.equal(iconComposerJson.groups?.[0]?.layers?.[0]?.["image-name"], "key-stave-stacked.svg");
  const iconComposerSvg = fs.readFileSync(
    path.resolve(tauriDir, "icons/Keystave.icon/Assets/key-stave-stacked.svg"),
    "utf8",
  );
  const stackedPaths = iconComposerSvg.match(/<path /g) ?? [];
  assert.equal(stackedPaths.length, 2, "Icon Composer layer uses two pure vector paths (KEY + STAVE)");
  assert.equal(iconComposerSvg.includes("<text"), false, "Icon Composer SVG must not contain <text>");

  const infoPlist = fs.readFileSync(path.resolve(tauriDir, "Info.plist"), "utf8");
  assert.ok(infoPlist.includes("<key>CFBundleName</key>"));
  assert.ok(infoPlist.includes("<key>CFBundleDisplayName</key>"));
  assert.ok(infoPlist.includes("<key>CFBundleIconName</key>"));
  assert.ok(infoPlist.includes("<string>Keystave</string>"));

  const os = await import("node:os");
  const devModuleUrl = new URL("../scripts/dev.mjs", import.meta.url).href;
  const {
    parseMacosCodeSigningIdentities,
    prepareMacosDevAppBundle,
    selectMacosDevSignIdentity,
  } = (await import(devModuleUrl)) as {
    parseMacosCodeSigningIdentities: (stdout: string) => Array<{ hash: string; name: string }>;
    selectMacosDevSignIdentity: (
      identities: Array<{ hash: string; name: string }>,
      envValue?: string,
    ) => string | null;
    prepareMacosDevAppBundle: (
      targetDir: string,
      opts?: {
        iconsDir?: string;
        sign?: boolean;
        signIdentity?: string | null;
        listIdentities?: () => string;
        runCodesign?: (appBundleDir: string, signIdentity: string) => void;
      },
    ) => string;
  };

  // Verify identity parsing & priority selection (`Keystave Dev` > `Apple Development:` > `Developer ID Application:`)
  const sampleIdentitiesOutput = [
    '  1) AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA "Some Other Cert"',
    '  2) BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB "Developer ID Application: Example Corp (TEAM123456)"',
    '  3) CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC "Apple Development: Alice Example (TEAM999999)"',
    '  4) DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD "Apple Development: Expired Cert" (CSSMERR_TP_CERT_EXPIRED)',
    '  5) EEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE "Keystave Dev"',
  ].join("\n");
  const parsedIdentities = parseMacosCodeSigningIdentities(sampleIdentitiesOutput);
  assert.deepEqual(parsedIdentities, [
    { hash: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", name: "Some Other Cert" },
    {
      hash: "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
      name: "Developer ID Application: Example Corp (TEAM123456)",
    },
    {
      hash: "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC",
      name: "Apple Development: Alice Example (TEAM999999)",
    },
    { hash: "EEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE", name: "Keystave Dev" },
  ]);
  assert.equal(
    selectMacosDevSignIdentity(parsedIdentities, ""),
    "EEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE",
  );
  assert.equal(
    selectMacosDevSignIdentity(parsedIdentities.slice(0, 3), ""),
    "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC",
  );
  assert.equal(
    selectMacosDevSignIdentity(parsedIdentities.slice(0, 2), ""),
    "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
  );
  assert.equal(selectMacosDevSignIdentity(parsedIdentities.slice(0, 1), ""), null);
  assert.equal(selectMacosDevSignIdentity([], ""), null);
  assert.equal(selectMacosDevSignIdentity(parsedIdentities, "Custom Identity"), "Custom Identity");
  assert.equal(selectMacosDevSignIdentity(parsedIdentities, "-"), "-");
  for (const disabled of ["none", "NONE", "off", "false", "0"]) {
    assert.equal(selectMacosDevSignIdentity(parsedIdentities, disabled), null);
  }

  const tmpTargetDir = fs.mkdtempSync(path.join(os.tmpdir(), "ks-dev-bundle-"));
  try {
    const rawBin = path.join(tmpTargetDir, "debug", "keystave-desktop-tauri");
    fs.mkdirSync(path.dirname(rawBin), { recursive: true });
    fs.writeFileSync(rawBin, "#!/bin/sh\necho v1\n", { mode: 0o755 });
    const appDir = path.join(tmpTargetDir, "debug", "Keystave.app");
    const contentsDir = path.join(appDir, "Contents");
    const macosBinDir = path.join(contentsDir, "MacOS");
    const codeSigDir = path.join(contentsDir, "_CodeSignature");
    const codeResourcesPath = path.join(codeSigDir, "CodeResources");

    // Pre-seed a hard-linked `Contents/MacOS/Keystave` to verify migration decouples inodes
    fs.mkdirSync(macosBinDir, { recursive: true });
    fs.linkSync(rawBin, path.join(macosBinDir, "Keystave"));
    assert.equal(
      fs.statSync(path.join(macosBinDir, "Keystave")).ino,
      fs.statSync(rawBin).ino,
    );

    const signCalls: Array<{ appBundleDir: string; identity: string }> = [];
    const mockCodesign = (appBundleDir: string, identity: string) => {
      signCalls.push({ appBundleDir, identity });
      fs.mkdirSync(path.join(appBundleDir, "Contents", "_CodeSignature"), { recursive: true });
      fs.writeFileSync(
        path.join(appBundleDir, "Contents", "_CodeSignature", "CodeResources"),
        "<plist/>",
        "utf8",
      );
    };

    const bundledBin = prepareMacosDevAppBundle(tmpTargetDir, {
      iconsDir: path.resolve(tauriDir, "icons"),
      sign: true,
      listIdentities: () => sampleIdentitiesOutput,
      runCodesign: mockCodesign,
    });
    assert.ok(bundledBin.endsWith(path.join("Keystave.app", "Contents", "MacOS", "Keystave")));
    assert.equal(fs.readFileSync(bundledBin, "utf8"), "#!/bin/sh\necho v1\n");
    assert.notEqual(fs.statSync(bundledBin).ino, fs.statSync(rawBin).ino);
    assert.equal(signCalls.length, 1);
    assert.equal(signCalls[0]?.appBundleDir, appDir);
    assert.equal(signCalls[0]?.identity, "EEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE");

    const bundledPlist = fs.readFileSync(path.join(contentsDir, "Info.plist"), "utf8");
    assert.ok(bundledPlist.includes("<key>CFBundleDisplayName</key>"));
    assert.ok(bundledPlist.includes("<string>Keystave</string>"));
    assert.ok(fs.existsSync(path.join(contentsDir, "Resources", "icon.icns")));
    // Stamp file must stay outside `Keystave.app` so it never alters sealed resources
    assert.ok(fs.existsSync(path.join(tmpTargetDir, "debug", ".Keystave.app.stamp.json")));
    assert.equal(fs.existsSync(path.join(appDir, ".Keystave.app.stamp.json")), false);
    assert.equal(fs.existsSync(path.join(contentsDir, ".Keystave.app.stamp.json")), false);

    // Repeating with unchanged binary, plist, and identity skips `runCodesign`
    prepareMacosDevAppBundle(tmpTargetDir, {
      iconsDir: path.resolve(tauriDir, "icons"),
      sign: true,
      listIdentities: () => sampleIdentitiesOutput,
      runCodesign: mockCodesign,
    });
    assert.equal(signCalls.length, 1);

    // Changing `signIdentity` re-signs without needlessly recopying the binary
    prepareMacosDevAppBundle(tmpTargetDir, {
      iconsDir: path.resolve(tauriDir, "icons"),
      sign: true,
      signIdentity: "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC",
      runCodesign: mockCodesign,
    });
    assert.equal(signCalls.length, 2);
    assert.equal(signCalls[1]?.identity, "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC");

    // Simulate incremental Rust link replacing `rawBin` with a new inode: refreshes binary & re-signs
    const nextTmp = `${rawBin}.next`;
    fs.writeFileSync(nextTmp, "#!/bin/sh\necho v2\n", { mode: 0o755 });
    fs.renameSync(nextTmp, rawBin);
    prepareMacosDevAppBundle(tmpTargetDir, {
      iconsDir: path.resolve(tauriDir, "icons"),
      sign: true,
      listIdentities: () => sampleIdentitiesOutput,
      runCodesign: mockCodesign,
    });
    assert.equal(fs.readFileSync(bundledBin, "utf8"), "#!/bin/sh\necho v2\n");
    assert.notEqual(fs.statSync(bundledBin).ino, fs.statSync(rawBin).ino);
    assert.equal(signCalls.length, 3);
    assert.ok(fs.existsSync(codeResourcesPath));

    // A failing `codesign` removes stale `_CodeSignature` and falls back cleanly without throwing
    const failingTmp = `${rawBin}.fail`;
    fs.writeFileSync(failingTmp, "#!/bin/sh\necho v3\n", { mode: 0o755 });
    fs.renameSync(failingTmp, rawBin);
    const origWarn = console.warn;
    console.warn = () => {};
    try {
      prepareMacosDevAppBundle(tmpTargetDir, {
        iconsDir: path.resolve(tauriDir, "icons"),
        sign: true,
        listIdentities: () => sampleIdentitiesOutput,
        runCodesign: () => {
          throw new Error("keychain locked");
        },
      });
    } finally {
      console.warn = origWarn;
    }
    assert.equal(fs.readFileSync(bundledBin, "utf8"), "#!/bin/sh\necho v3\n");
    assert.equal(fs.existsSync(codeSigDir), false);
  } finally {
    fs.rmSync(tmpTargetDir, { recursive: true, force: true });
  }
});

test("Deterministic settled-viewport fit-framing and Parallel Deduction (what-if) auto-focus frame unobstructed bounds in 2D and 3D", async () => {
  const { resolveCanvasWheelMinZoom } = await import("./workbench/canvas/sceneBounds.ts");
  const {
    KeystaveCameraRig3D,
    applyPersistedCanvasViewportState,
    centerCameraOnNode,
    centerCameraOnTerritory,
    computeFitCameraTargetForBounds,
    computeProjectSpatialLayout,
    computeSceneTargetWorldBounds,
    focusEntityThreadOnCanvas,
    focusWhatIfScenarioOnCanvas,
    prewarmInactiveViewDimension,
    resetCameraViewAndFit,
    resolveSettledCanvasViewportMetrics,
    setHeadlessTestSnapshot,
  } = await import("./index.ts");

  // 1. Small single-territory bounds cap at 92% zoom without over-magnifying
  const smallFit = computeFitCameraTargetForBounds(
    { minX: 0, minY: 0, maxX: 600, maxY: 280, centerX: 300, centerY: 140 },
    1280,
    800,
  );
  assert.equal(smallFit.targetZoom, 0.92);
  assert.equal(smallFit.targetPanX, Math.round(640 - 300 * 0.92));
  assert.equal(smallFit.targetPanY, Math.round(400 - 140 * 0.92));

  // 2. Large multi-territory bounds adaptively scale down (< 0.92) and respect Bottom Dock Layer 2 inset (68px)
  const hugeBounds = {
    minX: -240,
    minY: -160,
    maxX: 3960,
    maxY: 2440,
    centerX: 1860,
    centerY: 1140,
  };
  const hugeFit = computeFitCameraTargetForBounds(hugeBounds, 1280, 800, {
    bottomDockInset: 68,
  });
  assert.ok(hugeFit.targetZoom < 0.92 && hugeFit.targetZoom > 0);
  const unobstructedH = 800 - 68;
  assert.ok(Math.abs((hugeBounds.maxY - hugeBounds.minY) * hugeFit.targetZoom - (unobstructedH - 72)) < 1);
  assert.ok(hugeBounds.minX * hugeFit.targetZoom + hugeFit.targetPanX >= 35);
  assert.ok(hugeBounds.maxX * hugeFit.targetZoom + hugeFit.targetPanX <= 1280 - 35);
  assert.ok(hugeBounds.minY * hugeFit.targetZoom + hugeFit.targetPanY >= 35);
  assert.ok(hugeBounds.maxY * hugeFit.targetZoom + hugeFit.targetPanY <= unobstructedH - 35);
  assert.ok(Math.abs(hugeBounds.centerX * hugeFit.targetZoom + hugeFit.targetPanX - 640) <= 1);
  assert.ok(
    Math.abs(hugeBounds.centerY * hugeFit.targetZoom + hugeFit.targetPanY - unobstructedH * 0.5) <=
      1,
  );

  // 3. Build a multi-territory snapshot with 5 cases and 2 counterfactual `what-if/*` branches
  const caseIds = ["case-alpha", "case-beta", "case-gamma", "case-delta", "case-epsilon"];
  const vaultFiles = caseIds.map((cid, idx) => ({
    id: cid,
    rel_path: `cases/${cid}.md`,
    title: `Case ${idx + 1}`,
    kind: "case",
  }));

  const makeTestNode = (
    id: string,
    caseId: string,
    branchId: string,
    nodeType: string,
    layer: number,
    line: number,
    content: string,
  ) => ({
    node_id: `#${id}`,
    branch_id: branchId,
    case_id: caseId,
    tier: caseId.startsWith("prin") || caseId === "core-principles" ? "principle" : "case",
    track: "Core",
    rank: layer >= 5 ? 6 : layer,
    kind: nodeType,
    class: (
      nodeType === "fact"
        ? "evidence"
        : nodeType === "decision"
          ? "decision"
          : nodeType === "outcome"
            ? "outcome"
            : nodeType === "principle"
              ? "principle"
              : "claim"
    ) as import("./types.ts").NodeClass,
    status: "active",
    mesh_shape: "octahedron",
    event_time: "2026-07-01",
    recorded_at: "2026-07-01",
    invalidated_at: null,
    content,
    line_number: line,
    sources: [],
    pos_2d: { x: 0, y: 0, z: 0 },
    pos_2_5d: { x: 0, y: 0, z: 0 },
    pos_3d: { x: 0, y: 0, z: 0 },
  });

  const nodes = [
    // `case-alpha` mainline + `what-if/delay-launch` swimlane
    makeTestNode("f-alpha-1", "case-alpha", "main", "fact", 1, 4, "@W女士 提交首轮报价与排期"),
    makeTestNode("n-alpha-1", "case-alpha", "main", "note", 2, 5, "供应链交期存在两周缺口"),
    makeTestNode("d-alpha-1", "case-alpha", "main", "decision", 4, 6, "按原定 7 月中旬窗口上线"),
    makeTestNode("o-alpha-1", "case-alpha", "main", "outcome", 5, 7, "首周库存紧张"),
    makeTestNode(
      "wi-h1",
      "case-alpha",
      "what-if/delay-launch",
      "hypothesis",
      3,
      8,
      "若推迟两周上线可完成备货缓冲",
    ),
    makeTestNode(
      "wi-d1",
      "case-alpha",
      "what-if/delay-launch",
      "decision",
      4,
      9,
      "锁定 8 月初发布并同步渠道预售",
    ),

    // `case-beta` mainline + `what-if/audit-vendor` swimlane
    makeTestNode("f-beta-1", "case-beta", "main", "fact", 1, 4, "二供样品良率波动至 89%"),
    makeTestNode("n-beta-1", "case-beta", "main", "note", 2, 5, "批次校准参数未锁定"),
    makeTestNode("d-beta-1", "case-beta", "main", "decision", 4, 6, "维持双供应商并行供货"),
    makeTestNode(
      "wi-h2",
      "case-beta",
      "what-if/audit-vendor",
      "hypothesis",
      3,
      7,
      "若暂停二供并驻厂审计可消除不良批次",
    ),
    makeTestNode(
      "wi-d2",
      "case-beta",
      "what-if/audit-vendor",
      "decision",
      4,
      8,
      "切换主供单线保供两周",
    ),
  ];

  // Populate `case-gamma`, `case-delta`, `case-epsilon` so full project spans a wide multi-island canvas
  for (const extraCase of ["case-gamma", "case-delta", "case-epsilon"]) {
    for (let i = 1; i <= 8; i++) {
      const entityTag = extraCase === "case-delta" && i === 6 ? "@W女士 " : "";
      nodes.push(
        makeTestNode(
          `n-${extraCase}-${i}`,
          extraCase,
          "main",
          i % 3 === 0 ? "decision" : i % 2 === 0 ? "note" : "fact",
          (i % 4) + 1,
          i + 3,
          `${entityTag}${extraCase} 节点 ${i}`,
        ),
      );
    }
  }

  const edges = [
    {
      source_id: "#f-alpha-1",
      target_id: "#n-alpha-1",
      branch_id: "main",
      polarity: "positive",
      relation: "causes",
    },
    {
      source_id: "#n-alpha-1",
      target_id: "#d-alpha-1",
      branch_id: "main",
      polarity: "positive",
      relation: "supports",
    },
    {
      source_id: "#d-alpha-1",
      target_id: "#o-alpha-1",
      branch_id: "main",
      polarity: "positive",
      relation: "causes",
    },
    {
      source_id: "#d-alpha-1",
      target_id: "#wi-h1",
      branch_id: "what-if/delay-launch",
      polarity: "positive",
      relation: "supports",
    },
    {
      source_id: "#wi-h1",
      target_id: "#wi-d1",
      branch_id: "what-if/delay-launch",
      polarity: "positive",
      relation: "causes",
    },
    {
      source_id: "#f-beta-1",
      target_id: "#n-beta-1",
      branch_id: "main",
      polarity: "positive",
      relation: "causes",
    },
    {
      source_id: "#n-beta-1",
      target_id: "#d-beta-1",
      branch_id: "main",
      polarity: "positive",
      relation: "supports",
    },
    {
      source_id: "#d-beta-1",
      target_id: "#wi-h2",
      branch_id: "what-if/audit-vendor",
      polarity: "positive",
      relation: "supports",
    },
    {
      source_id: "#wi-h2",
      target_id: "#wi-d2",
      branch_id: "what-if/audit-vendor",
      polarity: "positive",
      relation: "causes",
    },
  ];

  const syntheticSnap = {
    active_project_id: "proj-whatif-framing",
    projects: [
      {
        project_id: "proj-whatif-framing",
        name: "What-If Framing QA",
        mode: "decision_os",
        description: "Multi-territory what-if framing",
        case_count: vaultFiles.length,
        node_count: nodes.length,
        edge_count: edges.length,
      },
    ],
    active_dimension: "2d" as const,
    active_theme_id: "cosmos",
    active_branch_id: "what-if/delay-launch",
    show_what_if_overlay: true,
    scrubber_timestamp: null,
    highlighted_entity: null,
    active_file_path: "cases/case-beta.md",
    active_file_content: "",
    vault_files: vaultFiles,
    entity_names: ["W女士"],
    overview: {
      total_cases: vaultFiles.length,
      active_nodes: nodes.length,
      falsified_nodes: 0,
      stale_nodes: 0,
      total_edges: edges.length,
      total_principles: 0,
      branches: ["main", "what-if/delay-launch", "what-if/audit-vendor"],
      what_if_details: [
        {
          branch_id: "what-if/delay-launch",
          parent_branch_id: "main",
          pivot_node_id: "#d-alpha-1",
          case_id: "case-alpha",
          title: "推迟两周发布",
          hypothesis: "若推迟两周上线可完成备货缓冲",
          node_count: 2,
        },
        {
          branch_id: "what-if/audit-vendor",
          parent_branch_id: "main",
          pivot_node_id: "#d-beta-1",
          case_id: "case-beta",
          title: "暂停二供驻厂审计",
          hypothesis: "若暂停二供并驻厂审计可消除不良批次",
          node_count: 2,
        },
      ],
      recent_mutations: [],
    },
    latest_frame: {
      frame_time_micros: 1200,
      node_count: nodes.length,
      edge_count: edges.length,
      active_visible_nodes_at_scrubber: nodes.length,
      restored_falsified_nodes_at_scrubber: 0,
    },
    scene: {
      nodes,
      edges,
    },
  };

  try {
    // 4. Settled canvas viewport geometry eliminates mid-transition Right Drawer width race & Bottom Dock occlusion
    setHeadlessTestSnapshot(syntheticSnap, {
      clearPersistedProjectId: "proj-whatif-framing",
      drawerExpanded: false,
      drawerWidth: 560,
      bottomDockOpen: false,
      viewMode: "2d",
      canvasScopeMode: "project",
    });
    // Idle prewarm always targets the dimension that is not on screen
    assert.equal(prewarmInactiveViewDimension(), "3d");
    setHeadlessTestSnapshot(syntheticSnap, { viewMode: "3d" });
    assert.equal(prewarmInactiveViewDimension(), "2d");
    setHeadlessTestSnapshot(syntheticSnap, { viewMode: "2d" });
    const closedMetrics = resolveSettledCanvasViewportMetrics(undefined, 800, undefined, 1440);
    assert.deepEqual(closedMetrics, {
      width: 1440,
      height: 800,
      unobstructedHeight: 800,
      centerX: 720,
      centerY: 400,
      bottomDockInset: 0,
    });

    setHeadlessTestSnapshot(syntheticSnap, {
      drawerExpanded: true,
      drawerWidth: 560,
      bottomDockOpen: true,
    });
    const openDrawerAndDockMetrics = resolveSettledCanvasViewportMetrics(
      undefined,
      800,
      undefined,
      1440,
    );
    assert.deepEqual(openDrawerAndDockMetrics, {
      width: 880,
      height: 800,
      unobstructedHeight: 732,
      centerX: 440,
      centerY: 366,
      bottomDockInset: 68,
    });

    // When both floating Left Sidebar (`248px`) and Right Drawer (`560px`) are expanded on a `1440px` stage,
    // unobstructed horizontal span is `[248 .. 880]` (`632px` wide) with visual center at `248 + 316 = 564`.
    setHeadlessTestSnapshot(syntheticSnap, {
      sidebarExpanded: true,
      sidebarWidth: 248,
      drawerExpanded: true,
      drawerWidth: 560,
      bottomDockOpen: true,
    });
    const bothDrawersOpenMetrics = resolveSettledCanvasViewportMetrics(
      undefined,
      800,
      undefined,
      1440,
    );
    assert.deepEqual(bothDrawersOpenMetrics, {
      width: 880,
      height: 800,
      unobstructedHeight: 732,
      centerX: 564,
      centerY: 366,
      bottomDockInset: 68,
    });

    // 5. Dense multi-territory `resetCameraViewAndFit` adaptively zooms out (< 0.92) so all 5 cases fit on screen
    for (const mode of ["2d", "3d"] as const) {
      setHeadlessTestSnapshot(syntheticSnap, {
        drawerExpanded: false,
        bottomDockOpen: false,
        viewMode: mode,
        canvasScopeMode: "project",
        showAllWhatIf: false,
      });
      const sceneBounds = computeSceneTargetWorldBounds(mode, -0.14, 0.72, 1280 / 800);
      const fitAll = resetCameraViewAndFit(true, 1280, 800, false);
      assert.equal(resolveCanvasWheelMinZoom(1280, 800), 0.01);
      assert.ok(
        fitAll.targetZoom < 0.92 && fitAll.targetZoom > 0,
        `Expected adaptive fit zoom < 0.92 in ${mode}, got ${fitAll.targetZoom}`,
      );
      assert.ok(sceneBounds.minX * fitAll.targetZoom + fitAll.targetPanX >= 34);
      assert.ok(sceneBounds.maxX * fitAll.targetZoom + fitAll.targetPanX <= 1280 - 34);
      assert.ok(sceneBounds.minY * fitAll.targetZoom + fitAll.targetPanY >= 34);
      assert.ok(sceneBounds.maxY * fitAll.targetZoom + fitAll.targetPanY <= 800 - 34);
    }

    // 6. `focusWhatIfScenarioOnCanvas({ kind: "branch" })`:
    //    - Auto-promotes `canvasScope` from `"file"` (where `case-beta.md` was active) to `"project"`
    //    - Frames BOTH mainline pivot `#d-alpha-1` AND counterfactual swimlane `#wi-h1`, `#wi-d1`
    //      inside the settled unobstructed `[0..880] × [0..732]` viewport (Right Drawer 560px + Bottom Dock 68px open)
    for (const mode of ["2d", "3d"] as const) {
      setHeadlessTestSnapshot(syntheticSnap, {
        drawerExpanded: true,
        drawerWidth: 560,
        bottomDockOpen: true,
        viewMode: mode,
        canvasScopeMode: "file",
        showAllWhatIf: false,
      });

      const branchCamera = focusWhatIfScenarioOnCanvas(
        {
          kind: "branch",
          branchId: "what-if/delay-launch",
          pivotNodeId: "d-alpha-1",
        },
        {
          overrideStageWidth: 1440,
          overrideViewportH: 800,
          bottomDockOpen: true,
        },
      );
      assert.ok(branchCamera, `focusWhatIfScenarioOnCanvas(branch) returned target in ${mode}`);

      // Verify `canvasScope` auto-promoted from `"file"` to `"project"`
      const postState = setHeadlessTestSnapshot(syntheticSnap);
      assert.equal(postState.canvasScope, "project");

      const layout = computeProjectSpatialLayout({
        mode,
        activeBranchId: "what-if/delay-launch",
        includeAllWhatIfBranches: false,
      });
      const alphaTerr = layout.territories.get("case-alpha")!;
      const rig3d =
        mode === "3d"
          ? new KeystaveCameraRig3D({
              yaw: -0.14,
              pitch: 0.72,
              lookAtX: 620,
              lookAtY: 320,
              orthoBlend: 0.42,
              aspectRatio: 880 / 732,
            })
          : null;

      for (const key of [
        "d-alpha-1::main",
        "wi-h1::what-if/delay-launch",
        "wi-d1::what-if/delay-launch",
      ]) {
        const off = layout.nodeOffsets.get(key)!;
        assert.ok(off, `Expected layout offset for ${key} in ${mode}`);
        const wx = alphaTerr.originX + off.dx;
        const wy = alphaTerr.originY + off.dy;
        const projCenter =
          mode === "2d" ? { x: wx + 114, y: wy + 41 } : rig3d!.projectPoint(wx, wy, 0);
        const screenX: number = projCenter.x * branchCamera.targetZoom + branchCamera.targetPanX;
        const screenY: number = projCenter.y * branchCamera.targetZoom + branchCamera.targetPanY;
        assert.ok(
          screenX >= 24 && screenX <= 880 - 24,
          `${key} screenX (${screenX}) inside settled drawer-unobstructed width [24..856] in ${mode}`,
        );
        assert.ok(
          screenY >= 24 && screenY <= 732 - 24,
          `${key} screenY (${screenY}) above open 68px Bottom Dock Layer 2 [24..708] in ${mode}`,
        );
      }
    }

    // 7. `focusWhatIfScenarioOnCanvas({ kind: "compare-all" })` frames all `what-if/*` branches across territories
    setHeadlessTestSnapshot(syntheticSnap, {
      drawerExpanded: false,
      bottomDockOpen: true,
      viewMode: "2d",
      canvasScopeMode: "file",
      showAllWhatIf: true,
    });
    const compareAllCamera = focusWhatIfScenarioOnCanvas(
      { kind: "compare-all" },
      { overrideViewportW: 1280, overrideViewportH: 800, bottomDockOpen: true },
    );
    assert.ok(compareAllCamera);
    assert.equal(setHeadlessTestSnapshot(syntheticSnap).canvasScope, "project");
    const compareLayout = computeProjectSpatialLayout({
      mode: "2d",
      activeBranchId: "what-if/delay-launch",
      includeAllWhatIfBranches: true,
    });
    for (const [terrId, key] of [
      ["case-alpha", "d-alpha-1::main"],
      ["case-alpha", "wi-d1::what-if/delay-launch"],
      ["case-beta", "d-beta-1::main"],
      ["case-beta", "wi-d2::what-if/audit-vendor"],
    ] as const) {
      const terr = compareLayout.territories.get(terrId)!;
      const off = compareLayout.nodeOffsets.get(key)!;
      const sx: number =
        (terr.originX + off.dx + 114) * compareAllCamera.targetZoom + compareAllCamera.targetPanX;
      const sy: number =
        (terr.originY + off.dy + 41) * compareAllCamera.targetZoom + compareAllCamera.targetPanY;
      assert.ok(sx >= 24 && sx <= 1280 - 24, `compare-all ${key} sx=${sx} inside [24..1256]`);
      assert.ok(sy >= 24 && sy <= 732 - 24, `compare-all ${key} sy=${sy} inside [24..708]`);
    }

    // 8. `focusWhatIfScenarioOnCanvas({ kind: "main", pivotNodeId: "d-alpha-1" })` re-anchors cleanly onto `case-alpha`
    const mainSnap = {
      ...syntheticSnap,
      active_branch_id: "main",
    };
    setHeadlessTestSnapshot(mainSnap, {
      drawerExpanded: true,
      drawerWidth: 560,
      bottomDockOpen: true,
      viewMode: "2d",
      showAllWhatIf: false,
    });
    const returnMainCam = focusWhatIfScenarioOnCanvas(
      { kind: "main", pivotNodeId: "d-alpha-1" },
      { overrideStageWidth: 1440, overrideViewportH: 800, bottomDockOpen: true },
    );
    const expectedAlphaTerrCam = centerCameraOnTerritory("case-alpha", {
      overrideStageWidth: 1440,
      overrideViewportH: 800,
      bottomDockOpen: true,
    });
    assert.deepEqual(returnMainCam, expectedAlphaTerrCam);

    // 9. `centerCameraOnNode` clamps readable zoom ([0.62..1.28]) and centers inside settled drawer/dock viewport
    applyPersistedCanvasViewportState({ zoom: 0.16, panX: -4000, panY: 3200, viewMode: "2d" });
    const nodeCam = centerCameraOnNode("#f-beta-1", {
      overrideStageWidth: 1440,
      overrideViewportH: 800,
      bottomDockOpen: true,
    });
    assert.ok(nodeCam);
    assert.equal(nodeCam.targetZoom, 0.62);
    const mainLayout2d = computeProjectSpatialLayout({
      mode: "2d",
      activeBranchId: "main",
      includeAllWhatIfBranches: false,
    });
    const betaTerr = mainLayout2d.territories.get("case-beta")!;
    const fBetaOff = mainLayout2d.nodeOffsets.get("f-beta-1::main")!;
    const fBetaScreenX: number =
      (betaTerr.originX + fBetaOff.dx + 114) * nodeCam.targetZoom + nodeCam.targetPanX;
    const fBetaScreenY: number =
      (betaTerr.originY + fBetaOff.dy + 41) * nodeCam.targetZoom + nodeCam.targetPanY;
    assert.ok(Math.abs(fBetaScreenX - 440) <= 1, `Node centered horizontally at 440, got ${fBetaScreenX}`);
    assert.ok(Math.abs(fBetaScreenY - 366) <= 1, `Node centered vertically at 366, got ${fBetaScreenY}`);

    // 10. `focusEntityThreadOnCanvas` frames multi-territory entity threads (`@W女士` in `case-alpha` + `case-delta`)
    setHeadlessTestSnapshot(mainSnap, {
      drawerExpanded: false,
      bottomDockOpen: false,
      viewMode: "2d",
      canvasScopeMode: "file",
    });
    const entityCam = focusEntityThreadOnCanvas("@W女士", {
      overrideViewportW: 1280,
      overrideViewportH: 800,
      bottomDockOpen: false,
    });
    assert.ok(entityCam);
    assert.equal(setHeadlessTestSnapshot(mainSnap).canvasScope, "project");
    for (const [terrId, key] of [
      ["case-alpha", "f-alpha-1::main"],
      ["case-delta", "n-case-delta-6::main"],
    ] as const) {
      const terr = mainLayout2d.territories.get(terrId)!;
      const off = mainLayout2d.nodeOffsets.get(key)!;
      const sx: number = (terr.originX + off.dx + 114) * entityCam.targetZoom + entityCam.targetPanX;
      const sy: number = (terr.originY + off.dy + 41) * entityCam.targetZoom + entityCam.targetPanY;
      assert.ok(sx >= 30 && sx <= 1280 - 30, `Entity node ${key} sx=${sx} inside viewport`);
      assert.ok(sy >= 30 && sy <= 800 - 30, `Entity node ${key} sy=${sy} inside viewport`);
    }

    // 11. Simultaneous Left Sidebar (`248px`) + Right Drawer (`560px`) + Bottom Dock (`68px`) framing:
    //     `resetCameraViewAndFit`, `centerCameraOnTerritory`, `centerCameraOnNode`, and `focusEntityThreadOnCanvas`
    //     keep 100% of focused targets strictly inside the unobstructed `[248..880] × [0..732]` viewport.
    setHeadlessTestSnapshot(mainSnap, {
      sidebarExpanded: true,
      sidebarWidth: 248,
      drawerExpanded: true,
      drawerWidth: 560,
      bottomDockOpen: true,
      viewMode: "2d",
      canvasScopeMode: "project",
      showAllWhatIf: false,
    });

    const bothOpenSceneBounds = computeSceneTargetWorldBounds("2d", -0.14, 0.72, 880 / 732);
    const bothOpenFitAll = resetCameraViewAndFit(false, undefined, 800, true, 1440);
    assert.ok(
      bothOpenSceneBounds.minX * bothOpenFitAll.targetZoom + bothOpenFitAll.targetPanX >= 248 + 30,
      "Scene left edge clears floating 248px left sidebar",
    );
    assert.ok(
      bothOpenSceneBounds.maxX * bothOpenFitAll.targetZoom + bothOpenFitAll.targetPanX <= 880 - 30,
      "Scene right edge clears expanded 560px right drawer",
    );

    const bothOpenNodeCam = centerCameraOnNode("#f-beta-1", {
      overrideStageWidth: 1440,
      overrideViewportH: 800,
      bottomDockOpen: true,
    });
    assert.ok(bothOpenNodeCam);
    const bothOpenNodeScreenX =
      (betaTerr.originX + fBetaOff.dx + 114) * bothOpenNodeCam.targetZoom +
      bothOpenNodeCam.targetPanX;
    const bothOpenNodeScreenY =
      (betaTerr.originY + fBetaOff.dy + 41) * bothOpenNodeCam.targetZoom +
      bothOpenNodeCam.targetPanY;
    assert.ok(
      Math.abs(bothOpenNodeScreenX - 564) <= 1,
      `Node centered horizontally at unobstructed midpoint 564, got ${bothOpenNodeScreenX}`,
    );
    assert.ok(
      Math.abs(bothOpenNodeScreenY - 366) <= 1,
      `Node centered vertically at unobstructed midpoint 366, got ${bothOpenNodeScreenY}`,
    );

    // Narrow unobstructed gap between wide Left Sidebar (`320px`) and Right Drawer (`520px` dragged, shown at the
    // `resolveCanvasDrawerMaxWidth` cap of `460px`) on a `1060px` stage (`280px` gap) adaptively caps
    // `centerCameraOnNode` zoom so the 228px node card (285px at zoom 1.25) never clips under either drawer.
    const { resolveCanvasDrawerMaxWidth } = await import("./workbench/drawer/drawerModel.ts");
    const narrowGapDrawerEdge = 1060 - Math.min(520, resolveCanvasDrawerMaxWidth(1060, 320));
    assert.equal(narrowGapDrawerEdge, 600);
    setHeadlessTestSnapshot(mainSnap, {
      sidebarExpanded: true,
      sidebarWidth: 320,
      drawerExpanded: true,
      drawerWidth: 520,
      bottomDockOpen: false,
      viewMode: "2d",
    });
    applyPersistedCanvasViewportState({ zoom: 1.25, panX: 0, panY: 0, viewMode: "2d" });
    const narrowGapNodeCam = centerCameraOnNode("#f-beta-1", {
      overrideStageWidth: 1060,
      overrideViewportH: 800,
      bottomDockOpen: false,
    });
    assert.ok(narrowGapNodeCam);
    const cardLeftScreenX =
      (betaTerr.originX + fBetaOff.dx) * narrowGapNodeCam.targetZoom + narrowGapNodeCam.targetPanX;
    const cardRightScreenX =
      (betaTerr.originX + fBetaOff.dx + 228) * narrowGapNodeCam.targetZoom +
      narrowGapNodeCam.targetPanX;
    assert.ok(
      cardLeftScreenX >= 320,
      `Focused node left edge (${cardLeftScreenX}) stays >= 320px left sidebar`,
    );
    assert.ok(
      cardRightScreenX <= narrowGapDrawerEdge,
      `Focused node right edge (${cardRightScreenX}) stays <= ${narrowGapDrawerEdge}px right drawer boundary`,
    );
  } finally {
    setHeadlessTestSnapshot(null, {
      clearPersistedProjectId: "proj-whatif-framing",
      drawerExpanded: false,
      drawerWidth: 560,
      bottomDockOpen: false,
      showAllWhatIf: false,
      canvasScopeMode: "project",
      viewMode: "3d",
    });
  }
});

test("3D What-If swimlane planar title tilt (Z = 1.2), 0.00px affine hit-testing, cloned-baseline deduplication, and multi-step sandbox lifecycle", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const {
    KeystaveCameraRig3D,
    computeTerritoryCaptionLayout3D,
    computeSwimlaneCaptionLayout3D,
    hitTestSwimlaneHeaderBox,
    filterAndOverlayCounterfactualScene,
    resolveCounterfactualStepRelation,
  } = await import("./index.ts");

  // 1. 3D Swimlane Caption (`computeSwimlaneCaptionLayout3D`) projects onto `Z = 1.2` plane, tilts identically
  //    with the 3D swimlane quad across camera yaw/pitch angles, and `hitTestSwimlaneHeaderBox` achieves 0.00px drift
  const laneMinX = 1480;
  const laneMinY = 910;
  const laneMaxX = 1860;
  for (const [yaw, pitch] of [
    [-0.14, 0.72],
    [-0.48, 0.44],
    [0.52, 0.65],
    [0.0, 0.92],
  ] as const) {
    const rig3d = new KeystaveCameraRig3D({
      yaw,
      pitch,
      lookAtX: 620,
      lookAtY: 320,
      orthoBlend: 0.42,
    });

    const terrLayout = computeTerritoryCaptionLayout3D(
      null,
      1420,
      860,
      2060,
      rig3d,
      "2025 W 合伙立项与止损复盘",
      8,
    );
    const laneLayout = computeSwimlaneCaptionLayout3D(
      null,
      laneMinX,
      laneMinY,
      laneMaxX,
      rig3d,
      "escrow-guard",
      "· #f-101 · 3",
    );

    // Swimlane top edge at Z = 1.2 (`p0 -> p1`) must share the exact planar tangent angle `atan2(ty, tx)`
    const p0 = rig3d.projectPoint(laneLayout.hdrMinX, laneLayout.hdrMinY, 1.2);
    const p1 = rig3d.projectPoint(
      laneLayout.hdrMinX + Math.max(80, Math.min(laneLayout.hdrW, laneLayout.pillW)),
      laneLayout.hdrMinY,
      1.2,
    );
    assert.ok(Math.hypot(laneLayout.originX - p0.x, laneLayout.originY - p0.y) < 1e-6);
    const edgeAngle = Math.atan2(p1.y - p0.y, p1.x - p0.x);
    const captionAngle = Math.atan2(laneLayout.ty, laneLayout.tx);
    assert.ok(
      Math.abs(edgeAngle - captionAngle) < 1e-6,
      `Swimlane caption angle (${captionAngle}) matches Z=1.2 plane edge (${edgeAngle})`,
    );

    // Territory (`Z = 0.5`) and Swimlane (`Z = 1.2`) tangent slopes are parallel under isometric/perspective tilt
    const terrAngle = Math.atan2(terrLayout.ty, terrLayout.tx);
    assert.ok(
      Math.abs(terrAngle - captionAngle) < 0.02,
      `Swimlane title slope (${captionAngle}) aligns with territory title slope (${terrAngle})`,
    );

    const swimlaneHitBox3d = {
      isSelectable: true,
      wx: laneLayout.headerWx,
      wy: laneLayout.headerWy,
      ww: laneLayout.headerWw,
      wh: laneLayout.headerWh,
      headerOriginX: laneLayout.originX,
      headerOriginY: laneLayout.originY,
      headerTx: laneLayout.tx,
      headerTy: laneLayout.ty,
      headerBx: laneLayout.bx,
      headerBy: laneLayout.by,
      headerLocalMinX: laneLayout.localMinX,
      headerLocalMaxX: laneLayout.localMaxX,
      headerLocalMinY: laneLayout.localMinY,
      headerLocalMaxY: laneLayout.localMaxY,
    };

    // Hit inside tilted pill across zoom levels, and miss above/below the tilted parallelogram
    for (const [z, pX, pY] of [
      [0.25, -420, 180],
      [0.92, 54, 38],
      [2.4, -1680, -940],
    ] as const) {
      const localInsideX = laneLayout.pillW * 0.45;
      const localInsideY = 13;
      const insideWx =
        laneLayout.originX + laneLayout.tx * localInsideX + laneLayout.bx * localInsideY;
      const insideWy =
        laneLayout.originY + laneLayout.ty * localInsideX + laneLayout.by * localInsideY;
      const unprojWx = ((insideWx * z + pX) - pX) / z;
      const unprojWy = ((insideWy * z + pY) - pY) / z;
      assert.equal(hitTestSwimlaneHeaderBox(swimlaneHitBox3d, unprojWx, unprojWy, "3d"), true);

      const outsideLocalY = 34; // below `localMaxY = 26.5`
      const outsideWx =
        laneLayout.originX + laneLayout.tx * localInsideX + laneLayout.bx * outsideLocalY;
      const outsideWy =
        laneLayout.originY + laneLayout.ty * localInsideX + laneLayout.by * outsideLocalY;
      assert.equal(hitTestSwimlaneHeaderBox(swimlaneHitBox3d, outsideWx, outsideWy, "3d"), false);
    }

    assert.equal(
      hitTestSwimlaneHeaderBox(
        { ...swimlaneHitBox3d, isSelectable: false },
        laneLayout.originX + laneLayout.tx * 20 + laneLayout.bx * 12,
        laneLayout.originY + laneLayout.ty * 20 + laneLayout.by * 12,
        "3d",
      ),
      false,
    );
  }

  // 2. Cloned-baseline deduplication + counterfactual `falsified`/`stale` overlay on `main` nodes
  const rawNodes = [
    {
      node_id: "f-101",
      case_id: "case-1",
      branch_id: "main",
      node_type: "fact",
      status: "active",
      invalidated_at: null,
      content: "签署意向书",
    },
    {
      node_id: "d-201",
      case_id: "case-1",
      branch_id: "main",
      node_type: "decision",
      status: "active",
      invalidated_at: null,
      content: "直接打款",
    },
    {
      node_id: "o-301",
      case_id: "case-1",
      branch_id: "main",
      node_type: "outcome",
      status: "active",
      invalidated_at: null,
      content: "资金受损",
    },
    // Cloned baseline rows in `what-if/escrow` after a counterfactual `! falsifies` cascade on `d-201 -> o-301`
    {
      node_id: "f-101",
      case_id: "case-1",
      branch_id: "what-if/escrow",
      node_type: "fact",
      status: "active",
      invalidated_at: null,
      content: "签署意向书",
    },
    {
      node_id: "d-201",
      case_id: "case-1",
      branch_id: "what-if/escrow",
      node_type: "decision",
      status: "falsified",
      invalidated_at: "2026-07-02T10:00:00Z",
      content: "直接打款",
    },
    {
      node_id: "o-301",
      case_id: "case-1",
      branch_id: "what-if/escrow",
      node_type: "outcome",
      status: "stale",
      invalidated_at: null,
      content: "资金受损",
    },
    // Genuine counterfactual steps in `what-if/escrow`
    {
      node_id: "w-dec-01",
      case_id: "case-1",
      branch_id: "what-if/escrow",
      node_type: "decision",
      status: "active",
      invalidated_at: null,
      content: "设立共管账户并否决无担保直付",
    },
    {
      node_id: "w-out-01",
      case_id: "case-1",
      branch_id: "what-if/escrow",
      node_type: "outcome",
      status: "active",
      invalidated_at: null,
      content: "零本金损失",
    },
  ];
  const rawEdges = [
    { source_id: "f-101", target_id: "d-201", relation: "CAUSES", polarity: "positive", branch_id: "main" },
    { source_id: "d-201", target_id: "o-301", relation: "CAUSES", polarity: "positive", branch_id: "main" },
    // Cloned baseline edges in `what-if/escrow` (must NOT render twice)
    { source_id: "f-101", target_id: "d-201", relation: "CAUSES", polarity: "positive", branch_id: "what-if/escrow" },
    { source_id: "d-201", target_id: "o-301", relation: "CAUSES", polarity: "positive", branch_id: "what-if/escrow" },
    // Genuine counterfactual edges
    { source_id: "w-dec-01", target_id: "d-201", relation: "FALSIFIES", polarity: "negative", branch_id: "what-if/escrow" },
    { source_id: "w-dec-01", target_id: "w-out-01", relation: "CAUSES", polarity: "positive", branch_id: "what-if/escrow" },
  ];

  const simActive = filterAndOverlayCounterfactualScene(rawNodes, rawEdges, "what-if/escrow", false);
  // Only the 3 `main` nodes + 2 genuine counterfactual steps remain (zero duplicate cloned baseline cards!)
  assert.equal(simActive.renderableNodes.length, 5);
  assert.deepEqual(
    simActive.renderableNodes.filter((n) => n.branch_id === "what-if/escrow").map((n) => n.node_id),
    ["w-dec-01", "w-out-01"],
  );
  // Only the 2 `main` edges + 2 genuine counterfactual edges remain
  assert.equal(simActive.renderableEdges.length, 4);
  // Counterfactual cascade overlays onto `main` nodes while simulating `what-if/escrow`
  assert.equal(simActive.counterfactualMainStatusOverrides.get("d-201")?.status, "falsified");
  assert.equal(simActive.counterfactualMainStatusOverrides.get("o-301")?.status, "stale");
  assert.equal(simActive.simulatedFalsifiedCount, 1);
  assert.equal(simActive.simulatedStaleCount, 1);
  assert.equal(
    simActive.renderableNodes.find((n) => n.node_id === "d-201" && n.branch_id === "main")?.status,
    "falsified",
  );
  assert.equal(
    simActive.renderableNodes.find((n) => n.node_id === "o-301" && n.branch_id === "main")?.status,
    "stale",
  );

  // Switching back to `main` or `showAllWhatIfBranches = true` keeps `main` nodes at their untouched baseline `"active"` status
  const simMain = filterAndOverlayCounterfactualScene(rawNodes, rawEdges, "main", false);
  assert.equal(simMain.counterfactualMainStatusOverrides.size, 0);
  assert.equal(
    simMain.renderableNodes.find((n) => n.node_id === "d-201" && n.branch_id === "main")?.status,
    "active",
  );

  assert.deepEqual(resolveCounterfactualStepRelation("w-dec-01", "what-if/escrow", rawEdges), {
    targetNodeId: "d-201",
    relation: "falsifies",
  });
  assert.deepEqual(resolveCounterfactualStepRelation("w-out-01", "what-if/escrow", rawEdges), {
    targetNodeId: "w-dec-01",
    relation: "causes",
  });

  // Fallback `resolveWhatIfBranchesByPivot` count excludes cloned `main` nodes
  const fallbackByPivot = resolveWhatIfBranchesByPivot(
    ["what-if/escrow"],
    undefined,
    rawNodes.map((n) => ({
      node_id: n.node_id,
      branch_id: n.branch_id,
      case_id: n.case_id,
      falsifies: n.node_id === "w-dec-01" ? ["#d-201"] : undefined,
      causes: n.node_id === "w-out-01" ? ["#w-dec-01"] : undefined,
    })),
  );
  assert.equal(fallbackByPivot.byPivotNodeId.get("d-201")?.[0]?.node_count, 2);

  // 3. index.html markup & Zero Left-Border Invariant check for `#doc-whatif-sandbox-bar` (`#whatif-step-modal` migrated to React Base UI, PIT-02)
  const srcDir = path.dirname(new URL(import.meta.url).pathname);
  const mainRs = fs.readFileSync(path.resolve(srcDir, "../index.html"), "utf8");
  for (const requiredToken of [
    'id="doc-whatif-sandbox-bar"',
    'data-whatif-sandbox-bar="true"',
  ]) {
    assert.ok(mainRs.includes(requiredToken), `index.html must include ${requiredToken}`);
  }
  assert.equal(mainRs.includes('id="whatif-step-modal"'), false);
  const sandboxCssStart = WORKBENCH_CSS.indexOf(".doc-whatif-sandbox-bar {");
  const sandboxCssEnd = WORKBENCH_CSS.indexOf(".whatif-step-branch-context {");
  assert.ok(sandboxCssStart > 0 && sandboxCssEnd > sandboxCssStart);
  const sandboxCssSlice = WORKBENCH_CSS.slice(sandboxCssStart, sandboxCssEnd + 400);
  assert.equal(/border-left/i.test(sandboxCssSlice), false);
});

test("selected-node incident edge highlighting (2D & 3D) and 0-node territory canvas omission", async () => {
  const {
    evaluateCanvasEdgeHighlightProfile,
    computeProjectSpatialLayout,
    computeSceneTargetWorldBounds,
    setHeadlessTestSnapshot,
  } = await import("./index.ts");

  // 1. Single-node selection (`#n-A` selected, `#n-B` and `#n-U` unselected) in both `2d` and `3d`:
  //    - Outgoing edge `#n-A -> #n-B` highlights at `targetHighlight = 1.0`, `targetParticle = 1.0`,
  //      bright `startAlpha` (> 0.90) at `#n-A`, and smooth fade-out toward unselected `#n-B`.
  //    - Incoming edge `#n-U -> #n-A` highlights at `targetHighlight = 1.0`, `targetParticle = 1.0`,
  //      bright `endAlpha` (> 0.90) at `#n-A`, and smooth fade-out toward unselected `#n-U`.
  //    - Unrelated edge `#n-C -> #n-D` dims cleanly to `targetHighlight = 0.0`, `targetParticle = 0.0`,
  //      and sits on a lower `drawRank` below highlighted incident edges.
  for (const mode of ["2d", "3d"] as const) {
    const outgoingSingle = evaluateCanvasEdgeHighlightProfile({
      mode,
      isDimmedOtherDoc: false,
      hasSelection: true,
      selectedCount: 1,
      isSourceSelected: true,
      isTargetSelected: false,
      isSourceHovered: false,
      isTargetHovered: false,
      hasActiveSpotlight: true,
      sourceInSpotlight: true,
      targetInSpotlight: false,
      sourceSpotMix: 1.0,
      targetSpotMix: 0.0,
      sourceEmphMix: 1.0,
      targetEmphMix: 0.0,
      sourceTemporalPresence: 1.0,
      targetTemporalPresence: 1.0,
      sourceTemporalPulse: 0.0,
      targetTemporalPulse: 0.0,
      edgeBranchAlpha: 1.0,
      backboneWeight: 0.4,
      idleHighlightBoost: 0.08,
      isWhatIf: false,
      edgeIntensity: "focus_reactive",
      sourceNodeWeight: 0.6,
      targetNodeWeight: 0.25,
    });
    assert.equal(outgoingSingle.isDirectSelected, true);
    assert.equal(outgoingSingle.targetHighlight, 1.0);
    assert.equal(outgoingSingle.targetParticle, 1.0);
    assert.ok(outgoingSingle.fadeProfile.startAlpha > 0.9, `Expected bright startAlpha in ${mode}`);
    assert.ok(
      outgoingSingle.fadeProfile.endAlpha < 0.3,
      `Expected smooth fade-out endAlpha in ${mode}`,
    );
    assert.equal(outgoingSingle.fadeProfile.fadesTowardTarget, true);

    const incomingSingle = evaluateCanvasEdgeHighlightProfile({
      mode,
      isDimmedOtherDoc: false,
      hasSelection: true,
      selectedCount: 1,
      isSourceSelected: false,
      isTargetSelected: true,
      isSourceHovered: false,
      isTargetHovered: false,
      hasActiveSpotlight: true,
      sourceInSpotlight: false,
      targetInSpotlight: true,
      sourceSpotMix: 0.0,
      targetSpotMix: 1.0,
      sourceEmphMix: 0.0,
      targetEmphMix: 1.0,
      sourceTemporalPresence: 1.0,
      targetTemporalPresence: 1.0,
      sourceTemporalPulse: 0.0,
      targetTemporalPulse: 0.0,
      edgeBranchAlpha: 1.0,
      backboneWeight: 0.4,
      idleHighlightBoost: 0.08,
      isWhatIf: false,
      edgeIntensity: "focus_reactive",
      sourceNodeWeight: 0.25,
      targetNodeWeight: 0.6,
    });
    assert.equal(incomingSingle.isDirectSelected, true);
    assert.equal(incomingSingle.targetHighlight, 1.0);
    assert.equal(incomingSingle.targetParticle, 1.0);
    assert.ok(incomingSingle.fadeProfile.endAlpha > 0.9, `Expected bright endAlpha in ${mode}`);
    assert.ok(
      incomingSingle.fadeProfile.startAlpha < 0.3,
      `Expected smooth fade-out startAlpha in ${mode}`,
    );
    assert.equal(incomingSingle.fadeProfile.fadesTowardSource, true);

    const unrelatedWhileSelected = evaluateCanvasEdgeHighlightProfile({
      mode,
      isDimmedOtherDoc: false,
      hasSelection: true,
      selectedCount: 1,
      isSourceSelected: false,
      isTargetSelected: false,
      isSourceHovered: false,
      isTargetHovered: false,
      hasActiveSpotlight: true,
      sourceInSpotlight: false,
      targetInSpotlight: false,
      sourceSpotMix: 0.0,
      targetSpotMix: 0.0,
      sourceEmphMix: 0.0,
      targetEmphMix: 0.0,
      sourceTemporalPresence: 1.0,
      targetTemporalPresence: 1.0,
      sourceTemporalPulse: 0.0,
      targetTemporalPulse: 0.0,
      edgeBranchAlpha: 1.0,
      backboneWeight: 0.4,
      idleHighlightBoost: 0.08,
      isWhatIf: false,
      edgeIntensity: "focus_reactive",
      sourceNodeWeight: 0.3,
      targetNodeWeight: 0.3,
    });
    assert.equal(unrelatedWhileSelected.isDirectSelected, false);
    assert.equal(unrelatedWhileSelected.targetHighlight, 0.0);
    assert.equal(unrelatedWhileSelected.targetParticle, 0.0);
    assert.ok(unrelatedWhileSelected.fadeProfile.startAlpha < 0.12);
    assert.ok(outgoingSingle.drawRank > unrelatedWhileSelected.drawRank);
    assert.ok(incomingSingle.drawRank > unrelatedWhileSelected.drawRank);

    // 2. `Shift + Click` multi-selection (`selectedCount = 2`):
    //    - Edge connecting two selected nodes lights up end-to-end (`startAlpha === endAlpha > 0.90`).
    //    - One-sided incident edge (`#n-A` selected, `#n-C` unselected) highlights (`0.90`) with fade-out.
    const bothSelected = evaluateCanvasEdgeHighlightProfile({
      mode,
      isDimmedOtherDoc: false,
      hasSelection: true,
      selectedCount: 2,
      isSourceSelected: true,
      isTargetSelected: true,
      isSourceHovered: false,
      isTargetHovered: false,
      hasActiveSpotlight: true,
      sourceInSpotlight: true,
      targetInSpotlight: true,
      sourceSpotMix: 1.0,
      targetSpotMix: 1.0,
      sourceEmphMix: 1.0,
      targetEmphMix: 1.0,
      sourceTemporalPresence: 1.0,
      targetTemporalPresence: 1.0,
      sourceTemporalPulse: 0.0,
      targetTemporalPulse: 0.0,
      edgeBranchAlpha: 1.0,
      backboneWeight: 0.5,
      idleHighlightBoost: 0.1,
      isWhatIf: false,
      edgeIntensity: "focus_reactive",
      sourceNodeWeight: 0.6,
      targetNodeWeight: 0.6,
    });
    assert.equal(bothSelected.isBothSelected, true);
    assert.equal(bothSelected.targetHighlight, 1.0);
    assert.ok(bothSelected.fadeProfile.startAlpha > 0.94);
    assert.equal(bothSelected.fadeProfile.startAlpha, bothSelected.fadeProfile.endAlpha);
    assert.equal(bothSelected.fadeProfile.fadesTowardSource, false);
    assert.equal(bothSelected.fadeProfile.fadesTowardTarget, false);

    const oneSidedMulti = evaluateCanvasEdgeHighlightProfile({
      mode,
      isDimmedOtherDoc: false,
      hasSelection: true,
      selectedCount: 2,
      isSourceSelected: true,
      isTargetSelected: false,
      isSourceHovered: false,
      isTargetHovered: false,
      hasActiveSpotlight: true,
      sourceInSpotlight: true,
      targetInSpotlight: false,
      sourceSpotMix: 1.0,
      targetSpotMix: 0.0,
      sourceEmphMix: 1.0,
      targetEmphMix: 0.0,
      sourceTemporalPresence: 1.0,
      targetTemporalPresence: 1.0,
      sourceTemporalPulse: 0.0,
      targetTemporalPulse: 0.0,
      edgeBranchAlpha: 1.0,
      backboneWeight: 0.4,
      idleHighlightBoost: 0.08,
      isWhatIf: false,
      edgeIntensity: "focus_reactive",
      sourceNodeWeight: 0.6,
      targetNodeWeight: 0.2,
    });
    assert.equal(oneSidedMulti.targetHighlight, 0.9);
    assert.equal(oneSidedMulti.targetParticle, 0.9);
    assert.equal(oneSidedMulti.fadeProfile.fadesTowardTarget, true);
    assert.ok(bothSelected.drawRank > oneSidedMulti.drawRank);
  }

  // 3. `0`-node territories (e.g., empty default `principles/core-principles.md` and empty draft `cases/empty-draft.md`)
  //    are omitted from spatial canvas layout & `Fit View` bounds, and materialize automatically once a node is added.
  const vaultFilesWithZeroNodeDocs = [
    {
      id: "case-populated",
      rel_path: "cases/case-populated.md",
      title: "Populated Case",
      kind: "case" as const,
      node_count: 2,
    },
    {
      id: "case-empty-draft",
      rel_path: "cases/case-empty-draft.md",
      title: "Empty Draft Case",
      kind: "case" as const,
      node_count: 0,
    },
    {
      id: "core-principles",
      rel_path: "principles/core-principles.md",
      title: "Core Principles",
      kind: "principle" as const,
      node_count: 0,
    },
  ];
  const baseNodes = [
    {
      node_id: "#f-1",
      branch_id: "main",
      case_id: "case-populated",
      tier: "case",
      track: "Core",
      rank: 1,
      kind: "fact",
      class: "evidence" as const,
      status: "active",
      mesh_shape: "octahedron",
      event_time: "2026-06-01",
      recorded_at: "2026-06-01",
      invalidated_at: null,
      content: "首个已确认事实",
      line_number: 4,
      sources: [],
      pos_2d: { x: 0, y: 0, z: 0 },
      pos_2_5d: { x: 0, y: 0, z: 0 },
      pos_3d: { x: 0, y: 0, z: 0 },
    },
    {
      node_id: "#d-1",
      branch_id: "main",
      case_id: "case-populated",
      tier: "case",
      track: "Core",
      rank: 4,
      kind: "decision",
      class: "decision" as const,
      status: "active",
      mesh_shape: "cube",
      event_time: "2026-06-02",
      recorded_at: "2026-06-02",
      invalidated_at: null,
      content: "关键执行决策",
      line_number: 5,
      sources: [],
      pos_2d: { x: 0, y: 0, z: 0 },
      pos_2_5d: { x: 0, y: 0, z: 0 },
      pos_3d: { x: 0, y: 0, z: 0 },
    },
  ];

  for (const algo of ["dag_layered", "chronological", "radial_hub", "compact_matrix"] as const) {
    for (const mode of ["2d", "3d"] as const) {
      const layout = computeProjectSpatialLayout({
        mode,
        algo,
        vaultFiles: vaultFilesWithZeroNodeDocs,
        sceneNodes: baseNodes,
        sceneEdges: [],
        projectId: "proj-zero-node-test",
      });
      assert.deepEqual(
        Array.from(layout.territories.keys()),
        ["case-populated"],
        `0-node territories must be omitted in ${algo} (${mode})`,
      );
      assert.equal(layout.territories.has("case-empty-draft"), false);
      assert.equal(layout.territories.has("core-principles"), false);
    }
  }

  // Verify `computeSceneTargetWorldBounds` is identical with or without 0-node files (zero Fit-View skew)
  try {
    const snapOnlyPopulated = {
      active_project_id: "proj-zero-bounds",
      projects: [],
      active_dimension: "3d" as const,
      active_theme_id: "cosmos",
      active_branch_id: "main",
      show_what_if_overlay: true,
      scrubber_timestamp: null,
      highlighted_entity: null,
      active_file_path: "cases/case-populated.md",
      active_file_content: "",
      vault_files: [vaultFilesWithZeroNodeDocs[0]],
      entity_names: [],
      overview: {
        total_cases: 1,
        active_nodes: 2,
        falsified_nodes: 0,
        stale_nodes: 0,
        total_edges: 0,
        total_principles: 0,
        branches: ["main"],
        what_if_details: [],
        recent_mutations: [],
      },
      latest_frame: {
        frame_time_micros: 900,
        node_count: 2,
        edge_count: 0,
        active_visible_nodes_at_scrubber: 2,
        restored_falsified_nodes_at_scrubber: 0,
      },
      scene: { nodes: baseNodes, edges: [] },
    };
    setHeadlessTestSnapshot(snapOnlyPopulated, { viewMode: "3d", canvasScopeMode: "project" });
    const boundsWithoutEmpty = computeSceneTargetWorldBounds("3d", -0.14, 0.72, 16 / 9);

    setHeadlessTestSnapshot(
      { ...snapOnlyPopulated, vault_files: vaultFilesWithZeroNodeDocs },
      { viewMode: "3d", canvasScopeMode: "project" },
    );
    const boundsWithEmpty = computeSceneTargetWorldBounds("3d", -0.14, 0.72, 16 / 9);
    assert.deepEqual(boundsWithEmpty, boundsWithoutEmpty);

    // Once a principle node `#prin-101` is distilled into `core-principles`, its territory materializes immediately
    const nodesWithPrinciple = [
      ...baseNodes,
      {
        ...baseNodes[0],
        node_id: "#prin-101",
        case_id: "core-principles",
        tier: "principle",
        rank: 6,
        kind: "principle",
        class: "principle" as const,
        content: "先锁定止损协议再投入资源",
      },
    ];
    const layoutAfterDistill = computeProjectSpatialLayout({
      mode: "3d",
      algo: "dag_layered",
      vaultFiles: vaultFilesWithZeroNodeDocs,
      sceneNodes: nodesWithPrinciple,
      sceneEdges: [],
      projectId: "proj-zero-node-test",
    });
    assert.deepEqual(Array.from(layoutAfterDistill.territories.keys()), [
      "case-populated",
      "core-principles",
    ]);
  } finally {
    setHeadlessTestSnapshot(null, {
      clearPersistedProjectId: "proj-zero-bounds",
      canvasScopeMode: "project",
      viewMode: "3d",
    });
  }
});












test("Node detail card: peek/inspect tiers, causal + entity model, and collision-free layout (2D & 3D)", async () => {
  const {
    DETAIL_CARD_MIN_FONT_PX,
    DETAIL_CARD_WIDTH,
    buildNodeDetailCardModel,
    collectNodeCardEntities,
    collectNodeCardRelations,
    fitTextToWidth,
    formatCardDate,
    interpolateDetailCardHeight,
    layoutNodeDetailCard,
    resolveCardWhatIfAction,
    resolveNodeDetailCardTier,
    wrapTextToLines,
  } = await import("./index.ts");

  // Deterministic text measurer: CJK glyphs are 1em wide, everything else 0.56em.
  const measure = (text: string, font: string): number => {
    const size = Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 12);
    let w = 0;
    for (const ch of text) w += (ch.codePointAt(0) ?? 0) > 0x2e80 ? size : size * 0.56;
    return w;
  };
  const fontPx = (font: string) => Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 0);

  // 1. Tiers: hover = peek, selected + hover or Shift-pinned = inspect, entity spotlight = rest ("none")
  const base = { isSelectable: true, isHovered: false, isSelected: false, isShiftPinned: false };
  assert.equal(resolveNodeDetailCardTier(base), "none");
  assert.equal(resolveNodeDetailCardTier({ ...base, isHovered: true }), "peek");
  assert.equal(resolveNodeDetailCardTier({ ...base, isHovered: true, isSelected: true }), "inspect");
  assert.equal(resolveNodeDetailCardTier({ ...base, isSelected: true }), "none");
  assert.equal(resolveNodeDetailCardTier({ ...base, isSelected: true, isShiftPinned: true }), "inspect");
  assert.equal(resolveNodeDetailCardTier({ ...base, isHighlightedEntity: true }), "none");
  assert.equal(resolveNodeDetailCardTier({ ...base, isSelected: true, isEntityFocusSelected: true }), "none");
  assert.equal(
    resolveNodeDetailCardTier({ ...base, isHovered: true, isHighlightedEntity: true }),
    "peek",
  );
  assert.equal(resolveNodeDetailCardTier({ ...base, isSelectable: false, isHovered: true }), "none");

  // 2. Causal relations: direction, polarity, per-direction limit + totals, branch isolation, falsifier
  const mk = (id: string, content: string, branch = "main", line = 1) => ({
    node_id: id, branch_id: branch, case_id: "pricing", track: "Growth", rank: 1,
    kind: "fact", class: "evidence" as const, status: "active", mesh_shape: "box", event_time: "2026-01-12",
    recorded_at: "2026-01-12T08:00:00Z", invalidated_at: null, content, line_number: line,
    sources: [], pos_2d: { x: 0, y: 0, z: 0 }, pos_2_5d: { x: 0, y: 0, z: 0 }, pos_3d: { x: 0, y: 0, z: 0 },
  });
  const edge = (s: string, t2: string, relation: string, polarity = "positive", branch = "main") => ({
    source_id: s, target_id: t2, branch_id: branch, polarity, relation,
  });
  const scene = {
    nodes: [
      { ...mk("#d-401", "决策：不做全量降价，改为三年期预付折扣 + 功能分层", "main", 23), kind: "decision", class: "decision" as const, rank: 4,
        status: "falsified", invalidated_at: "2026-02-03T09:00:00Z" },
      mk("n-301", "价格弹性测算：客单价下调 12% 需新增 40% 客户"),
      mk("f-009", "大客户集中投诉迁移摩擦"),
      mk("o-501", "结果：预付合同占比 34%"),
      mk("f-102", "6 家大客户集中提工单"),
      mk("prin-101", "定价跟随价值而非竞品"),
    ],
    edges: [
      edge("n-301", "d-401", "CAUSES"),
      edge("#f-009", "#d-401", "falsifies", "negative"),
      edge("d-401", "o-501", "causes"),
      edge("d-401", "f-102", "causes"),
      edge("d-401", "prin-101", "links"),
      edge("d-401", "ghost-1", "depends_on"),
      edge("d-401", "o-501", "causes"),
      edge("d-401", "o-501", "causes", "positive", "what-if/alt"),
    ],
  };
  const rel = collectNodeCardRelations(scene, "d-401", "main", 3);
  assert.equal(rel.upstreamTotal, 2);
  assert.deepEqual(rel.upstream.map((r) => [r.peerId, r.relation, r.isNegative]), [
    ["n-301", "causes", false],
    ["f-009", "falsifies", true],
  ]);
  assert.equal(rel.downstreamTotal, 4, "duplicate and other-branch edges are not counted");
  assert.equal(rel.downstream.length, 3);
  assert.equal(rel.falsifiedBy?.peerId, "f-009");
  const ghost = collectNodeCardRelations(scene, "d-401", "main", 10).downstream.find((r) => r.peerId === "ghost-1");
  assert.equal(ghost?.peerMissing, true);
  assert.ok(ghost?.peerSnippet.includes("#ghost-1"));
  assert.equal(ghost?.peerLineNumber, null);
  assert.equal(collectNodeCardRelations(scene, "d-401", "what-if/alt", 3).downstreamTotal, 1);

  // 3. Entities come from the scene's `entity_ribbons`
  const ribbons = {
    林悦: { entity_name: "林悦", node_ids: ["d-401", "n-301"] },
    周航: { entity_name: "周航", node_ids: ["#d-401"] },
    陈工: { entity_name: "陈工", node_ids: ["f-102"] },
  };
  assert.deepEqual(collectNodeCardEntities(ribbons, "d-401"), ["林悦", "周航"]);
  assert.deepEqual(collectNodeCardEntities(undefined, "d-401"), []);

  // 4. What-if action resolution
  const pivot = { branch_id: "what-if/prepay", parent_branch_id: "main", pivot_node_id: "d-401",
    case_id: "pricing", title: "预付", hypothesis: "全部预付", node_count: 2 };
  assert.deepEqual(
    [resolveCardWhatIfAction({ cleanId: "d-401", nodeBranchId: "main", pivotBranches: [], activeSimBranchId: null })]
      .map((a) => [a.action, a.branchId]),
    [["create-branch", "what-if/plan-d-401"]],
  );
  assert.equal(resolveCardWhatIfAction({ cleanId: "d-401", nodeBranchId: "main", pivotBranches: [pivot], activeSimBranchId: null }).action, "switch-branch");
  assert.equal(resolveCardWhatIfAction({ cleanId: "x", nodeBranchId: "what-if/prepay", pivotBranches: [], activeSimBranchId: null }).action, "append-step");
  const onSim = resolveCardWhatIfAction({ cleanId: "d-401", nodeBranchId: "main", pivotBranches: [], activeSimBranchId: "what-if/prepay" });
  assert.deepEqual([onSim.action, onSim.branchId], ["append-step", "what-if/prepay"]);

  // 5. Model: human labels instead of machine tokens
  assert.equal(formatCardDate("2026-02-03T09:00:00Z"), "2026-02-03");
  assert.equal(formatCardDate(""), null);
  const decisionNode = scene.nodes[0];
  const model = buildNodeDetailCardModel({
    node: decisionNode,
    effectiveStatus: "falsified",
    projectMode: "decision_os",
    scene,
    entityRibbons: ribbons,
    pivotBranches: [],
    activeSimBranchId: null,
    fileRelPath: "cases/2026-q1-pricing-reset.md",
    sources: [{ raw: "sources/a.md#L3-L9", relPath: "sources/a.md", startLine: 3, endLine: 9, label: "价格访谈背景 · L3-9" }],
  });
  assert.equal(model.cleanId, "d-401");
  assert.equal(model.idLabel, "#d-401");
  assert.equal(model.statusTone, "danger");
  assert.equal(model.statusLabel, "已证伪");
  assert.equal(model.typeLabel, resolveChineseNodeTypeLabel("decision", "decision_os"));
  assert.equal(model.dateLabel, "2026-01-12");
  assert.equal(model.invalidatedLabel, "2026-02-03");
  assert.equal(model.locationLabel, "2026-q1-pricing-reset.md:L23");
  assert.deepEqual(model.entities, ["林悦", "周航"]);
  assert.equal(model.whatIf?.action, "create-branch");

  // 6. Layout: no header collisions, wrapped body, peek < inspect, everything inside the card, fonts >= 11px
  const longModel = {
    ...model,
    idLabel: "#a-very-long-machine-identifier-0042",
    typeLabel: "非常长的节点类型名称用于测试截断",
    badges: [{ text: "RISK", accentHex: "#F59E0B" }],
    content: "竞品 A 宣布全线下调 18%，同期我方续费率降至 71%。".repeat(8),
    pluginActions: [1, 2, 3, 4].map((i) => ({ key: `p${i}`, label: `插件动作 ${i}`, accentHex: "#818CF8", onActivate: () => {} })),
  };
  const layout = layoutNodeDetailCard(longModel, measure);
  assert.equal(layout.width, DETAIL_CARD_WIDTH);
  const inner = { min: layout.padX - 0.01, max: layout.width - layout.padX + 0.01 };
  const allRuns = [
    ...layout.header.left, ...layout.header.peekRight, ...layout.header.inspectRight,
    ...layout.body.peekLines, ...layout.body.inspectLines,
    ...(layout.peekMeta?.left ? [layout.peekMeta.left] : []),
    ...(layout.peekMeta?.counters.map((c) => c.run) ?? []),
    ...layout.sections.flatMap((s) => [s.title, ...s.rows.flatMap((r) => r.runs)]),
    ...layout.buttons.map((b) => b.label),
    ...(layout.location ? [layout.location] : []),
  ];
  for (const run of allRuns) {
    assert.ok(fontPx(run.font) >= DETAIL_CARD_MIN_FONT_PX, `font too small: ${run.font}`);
    assert.ok(run.x >= inner.min && run.x + run.width <= inner.max, `run "${run.text}" leaves the card`);
    assert.ok(Math.abs(measure(run.text, run.font) - run.width) < 0.01, "run width is the measured width");
  }
  for (const rightRuns of [layout.header.peekRight, layout.header.inspectRight]) {
    const leftEnd = Math.max(...layout.header.left.map((r) => r.x + r.width));
    const rightStart = Math.min(...rightRuns.map((r) => r.x));
    assert.ok(leftEnd + 6 <= rightStart, "header left group never collides with the right group");
  }
  assert.ok(layout.body.peekLines.length <= 4 && layout.body.peekLines.at(-1)!.text.endsWith("…"));
  assert.ok(layout.body.inspectLines.length > layout.body.peekLines.length && layout.body.inspectLines.length <= 8);
  assert.ok(layout.peekHeight < layout.inspectHeight);
  assert.equal(interpolateDetailCardHeight(layout, 0), layout.peekHeight);
  assert.equal(interpolateDetailCardHeight(layout, 1), layout.inspectHeight);
  const lastSection = layout.sections.at(-1)!;
  assert.ok(lastSection.rows.every((r) => r.top >= lastSection.dividerY));
  assert.ok(layout.buttons.every((b) => b.x >= layout.padX && b.x + b.w <= layout.width - layout.padX + 0.01));
  for (let i = 0; i < layout.buttons.length; i++) {
    for (let j = i + 1; j < layout.buttons.length; j++) {
      const a = layout.buttons[i];
      const b = layout.buttons[j];
      const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
      assert.equal(overlap, false, "action buttons wrap instead of overlapping");
    }
  }
  assert.ok(new Set(layout.buttons.map((b) => b.y)).size >= 2, "too many actions wrap onto a second row");
  assert.ok(layout.buttons.at(-1)!.y + layout.buttons.at(-1)!.h <= layout.inspectHeight);

  // Sections carry their click targets; the causal section lists both directions
  const causal = layout.sections.find((s) => s.id === "causal");
  assert.ok(causal);
  assert.equal(causal!.rows.filter((r) => r.hit?.kind === "relation").length, 5);
  assert.ok(causal!.rows.some((r) => r.runs.some((run) => run.text === "另有 1 个下游节点")), "hidden downstream count");
  const context = layout.sections.find((s) => s.id === "context");
  assert.equal(context!.rows.filter((r) => r.hit?.kind === "source").length, 1);
  assert.ok(context!.rows.some((r) => r.icon === "falsified"));
  assert.ok(layout.buttons.some((b) => b.hit.kind === "what-if"));

  // Truncated and omitted items carry full tooltip strings and emit WorldCardTooltipHitBox targets
  assert.equal(layout.body.peekLines[0]?.tooltip, longModel.content);
  assert.equal(layout.body.inspectLines[0]?.tooltip, longModel.content);
  assert.equal(layout.header.inspectRight[0]?.tooltip, longModel.idLabel);
  const hiddenCausalRow = causal!.rows.find((r) => r.runs.some((run) => run.text === "另有 1 个下游节点"));
  assert.ok(hiddenCausalRow?.tooltip?.includes("#ghost-1"), "hidden causal row tooltip lists omitted relation");
  const noopCtx = new Proxy(
    { globalAlpha: 1 },
    {
      get(target, prop) {
        if (prop === "globalAlpha") return target.globalAlpha;
        if (prop === "measureText") {
          return (text: string) => ({ width: measure(text, "500 12px x") });
        }
        return () => {};
      },
      set(target, prop, value) {
        if (prop === "globalAlpha") target.globalAlpha = value;
        return true;
      },
    },
  ) as unknown as CanvasRenderingContext2D;
  const peekTooltips: import("./index.ts").WorldCardTooltipHitBox[] = [];
  const { drawNodeDetailCardContent } = await import("./index.ts");
  drawNodeDetailCardContent(
    noopCtx,
    { model: longModel, layout },
    {
      left: 0,
      top: 0,
      alpha: 1,
      inspectMix: 0,
      accent: "#5AB8F5",
      hits: {
        originX: 100,
        originY: 200,
        scale: 1,
        isInteractive: true,
        sources: [],
        relations: [],
        whatIf: [],
        plugins: [],
        tooltips: peekTooltips,
      },
    },
  );
  assert.ok(
    peekTooltips.some((t) => t.key.startsWith("tip::body::") && t.text === longModel.content),
    "peek tier emits full body tooltip hit box when truncated",
  );
  const inspectTooltips: import("./index.ts").WorldCardTooltipHitBox[] = [];
  drawNodeDetailCardContent(
    noopCtx,
    { model: longModel, layout },
    {
      left: 0,
      top: 0,
      alpha: 1,
      inspectMix: 1,
      accent: "#5AB8F5",
      hits: {
        originX: 100,
        originY: 200,
        scale: 1,
        isInteractive: true,
        sources: [],
        relations: [],
        whatIf: [],
        plugins: [],
        tooltips: inspectTooltips,
      },
    },
  );
  assert.ok(
    inspectTooltips.some((t) => t.key.startsWith("tip::body::") && t.text === longModel.content),
    "inspect tier emits full body tooltip hit box when truncated",
  );
  assert.ok(
    inspectTooltips.some((t) => t.text.includes("#ghost-1")),
    "inspect tier emits omitted causal relation tooltip hit box",
  );
  assert.ok(
    inspectTooltips.some((t) => t.text === longModel.idLabel),
    "inspect tier emits truncated header #id tooltip hit box",
  );

  // A bare node gets no causal section, and its peek meta row stays inside the card
  const bare = layoutNodeDetailCard(
    buildNodeDetailCardModel({
      node: mk("lonely", "孤立节点"),
      effectiveStatus: "active",
      projectMode: "decision_os",
      scene: { nodes: [mk("lonely", "孤立节点")], edges: [] },
      pivotBranches: [],
      activeSimBranchId: null,
      fileRelPath: null,
    }),
    measure,
  );
  assert.equal(bare.sections.some((s) => s.id === "causal"), false);
  assert.ok(bare.peekHeight >= 60 && bare.peekHeight < bare.inspectHeight);

  // Stale nodes expose clear "恢复为有效" (`#10b981`) and "标记为已证伪" (`#f43f5e`) actions on live head,
  // with tooltips and secondary confirmation before mutating
  const staleNode = { ...mk("stale-1", "待复核决策节点"), status: "stale" };
  // Activating a stale node action opens the secondary confirmation modal without mutating immediately
  const {
    closeActionConfirmModal,
    confirmActionConfirmModal,
    requestUndoMutationWithConfirm,
    setHeadlessTestSnapshot,
    stepActionConfirmModalState,
    createInitialActionConfirmModalState,
  } = await import("./index.ts");
  const { wb } = await import("./workbench/core/state.ts");
  setHeadlessTestSnapshot({
    active_project_id: "proj-confirm-test",
    active_project_root: "/confirm-test",
    active_dimension: "2.5d",
    active_theme_id: "cosmos",
    active_branch_id: "main",
    show_what_if_overlay: false,
    scrubber_timestamp: null,
    highlighted_entity: null,
    active_file_path: "cases/2026-q1-pricing-reset.md",
    active_file_content: "",
    entity_names: [],
    projects: [],
    vault_files: [],
    overview: {
      total_cases: 1,
      active_nodes: 0,
      falsified_nodes: 0,
      stale_nodes: 1,
      total_edges: 0,
      total_principles: 0,
      branches: ["main"],
      recent_mutations: [
        {
          mutation_id: "mut-99",
          case_id: "2026-q1-pricing-reset",
          file_path: "cases/2026-q1-pricing-reset.md",
          source_channel: "ui",
          summary: "Invalidate node #stale-1",
          undone: false,
          created_at: "2026-11-10T04:00:00Z",
        },
      ],
    },
    latest_frame: {
      frame_time_micros: 0,
      node_count: 1,
      edge_count: 0,
      active_visible_nodes_at_scrubber: 1,
      restored_falsified_nodes_at_scrubber: 0,
    },
    scene: {
      nodes: [{ ...staleNode }],
      edges: [],
      entity_ribbons: {},
    },
  });

  // Card actions capture the project shown when the card is rendered.
  const staleModel = buildNodeDetailCardModel({
    node: staleNode,
    effectiveStatus: "stale",
    projectMode: "decision_os",
    scene: { nodes: [staleNode], edges: [] },
    pivotBranches: [],
    activeSimBranchId: null,
    fileRelPath: "cases/2026-q1-pricing-reset.md",
  });
  assert.deepEqual(
    staleModel.pluginActions.map((a) => [a.key, a.label, a.accentHex]),
    [
      ["revalidate-stale", "恢复为有效", "#10b981"],
      ["cascade-invalidate", "标记为已证伪", "#f43f5e"],
    ],
  );
  assert.ok(
    staleModel.pluginActions.every((a) => Boolean(a.tooltip && a.tooltip.includes("二次确认"))),
    "both stale review actions include clear confirmation tooltips",
  );
  const staleLayout = layoutNodeDetailCard(staleModel, measure);
  const actionBtnTooltips = staleLayout.buttons.filter((b) => b.key.startsWith("plugin-chip::")).map((b) => b.tooltip);
  assert.equal(actionBtnTooltips.length, 2);
  assert.ok(actionBtnTooltips.every((tip) => Boolean(tip && tip.includes("二次确认"))));

  await staleModel.pluginActions[1].onActivate();
  assert.equal(wb.actionConfirmModalState.isOpen, true, "clicking 标记为已证伪 opens confirmation modal first");
  assert.equal(wb.actionConfirmModalState.tone, "danger");
  assert.equal(
    wb.SNAP?.scene.nodes[0]?.status,
    "stale",
    "node status is NOT mutated before the user confirms in the dialog",
  );
  closeActionConfirmModal("cancel");
  assert.equal(wb.actionConfirmModalState.isOpen, false);
  assert.equal(wb.SNAP?.scene.nodes[0]?.status, "stale", "canceling leaves the node status untouched");

  await staleModel.pluginActions[0].onActivate();
  assert.equal(wb.actionConfirmModalState.isOpen, true, "clicking 恢复为有效 opens confirmation modal first");
  assert.equal(wb.actionConfirmModalState.tone, "valid");
  assert.equal(wb.SNAP?.scene.nodes[0]?.status, "stale");
  const previousApplied = hooks.onSnapshotApplied;
  const globals = globalThis as { window?: unknown };
  const previousWindow = globals.window;
  hooks.onSnapshotApplied = () => {};
  globals.window = {
    __TAURI__: { core: {
      invoke: async (_: string, args: { command: string; payload: Record<string, unknown> }) => {
        assert.equal(args.command, "revalidate_stale_node");
        assert.deepEqual(args.payload._origin, {
          project_id: "proj-confirm-test", project_root: "/confirm-test", branch_id: "main",
        });
        assert.equal(wb.SNAP?.scene.nodes[0]?.status, "stale", "wait for the host before changing status");
        return { ...wb.SNAP, scene: { nodes: [{ ...staleNode, status: "active" }], edges: [] } };
      },
    } },
  };
  try {
    await confirmActionConfirmModal();
  } finally {
    hooks.onSnapshotApplied = previousApplied;
    if (previousWindow === undefined) delete globals.window;
    else globals.window = previousWindow;
  }
  assert.equal(wb.actionConfirmModalState.isOpen, false);
  assert.equal(wb.SNAP?.scene.nodes[0]?.status, "active", "confirming applies the host status update");

  let undoConfirmedCount = 0;
  requestUndoMutationWithConfirm({
    mutationId: "mut-99",
    onConfirm: () => {
      undoConfirmedCount += 1;
    },
  });
  assert.equal(wb.actionConfirmModalState.isOpen, true);
  assert.equal(wb.actionConfirmModalState.actionKey, "undo-mutation::mut-99");
  assert.equal(undoConfirmedCount, 0);
  await confirmActionConfirmModal();
  assert.equal(undoConfirmedCount, 1);

  const initConfirm = createInitialActionConfirmModalState();
  const openedConfirm = stepActionConfirmModalState(initConfirm, {
    type: "open",
    actionKey: "test-op",
    tone: "danger",
    title: "确认",
    description: "描述",
    targetBadge: "#n-1",
    confirmLabel: "确定",
    cancelLabel: "取消",
  });
  assert.equal(openedConfirm.isOpen, true);
  assert.equal(stepActionConfirmModalState(openedConfirm, { type: "dismiss" }).isOpen, false);
  assert.equal(
    INDEX_HTML.includes('id="ks-action-confirm-modal"'),
    false,
    "ActionConfirmDialog migrated to React Base UI (PIT-02 single markup source)",
  );

  const staleScrubbedModel = buildNodeDetailCardModel({
    node: staleNode,
    effectiveStatus: "stale",
    projectMode: "decision_os",
    scene: { nodes: [staleNode], edges: [] },
    pivotBranches: [],
    activeSimBranchId: null,
    fileRelPath: "cases/2026-q1-pricing-reset.md",
    asOf: "2026-04-01",
  });
  assert.equal(staleScrubbedModel.pluginActions.length, 0);

  // Text helpers
  assert.equal(fitTextToWidth("abcdef", 1000, "12px x", measure), "abcdef");
  const fitted = fitTextToWidth("abcdefghijklmnop", 40, "12px x", measure);
  assert.ok(fitted.endsWith("…") && measure(fitted, "12px x") <= 40);
  assert.deepEqual(wrapTextToLines("", 100, "12px x", 3, measure), []);
  assert.ok(wrapTextToLines("ab ".repeat(40), 60, "12px x", 3, measure).length === 3);
});

test("Node detail card: relation rows read as sentences about this node, and peek counters explain themselves", async () => {
  const { buildNodeDetailCardModel, drawNodeDetailCardContent, formatCardRelationPhrase, layoutNodeDetailCard } =
    await import("./index.ts");
  const { wb } = await import("./workbench/core/state.ts");
  const measure = (text: string, font: string): number => {
    const size = Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 12);
    let w = 0;
    for (const ch of text) w += (ch.codePointAt(0) ?? 0) > 0x2e80 ? size : size * 0.56;
    return w;
  };
  const previousLang = wb.currentLang;
  try {
    // 1. Each relation is a sentence frame around the peer whose omitted subject is this node:
    //    downstream "导致 C" (this causes C), upstream "由 A 导致" / "被 X 证伪" (this is caused / falsified by)
    const frames = (lang: "zh" | "en") => {
      wb.currentLang = lang;
      return ["causes", "supports", "depends_on", "links", "falsifies", "supersedes", "custom_rel"].map((r) =>
        (["out", "in"] as const).map((dir) => {
          const { before, after } = formatCardRelationPhrase(r, dir);
          return `${before}|${after}`;
        }),
      );
    };
    assert.deepEqual(frames("zh"), [
      ["导致|", "由|导致"],
      ["支持|", "受|支持"],
      ["依赖|", "被|依赖"],
      ["关联|", "与|关联"],
      ["证伪|", "被|证伪"],
      ["取代|", "被|取代"],
      ["custom rel|", "|custom rel"],
    ]);
    assert.deepEqual(frames("en"), [
      ["causes|", "caused by|"],
      ["supports|", "supported by|"],
      ["depends on|", "required by|"],
      ["links to|", "linked from|"],
      ["falsifies|", "falsified by|"],
      ["supersedes|", "superseded by|"],
      ["custom rel|", "|custom rel"],
    ]);

    // 2. On B's card, "A causes B" reads 由 A 导致 / caused by A
    const mk = (id: string, content: string) => ({
      node_id: id, branch_id: "main", case_id: "ops", track: "Ops", rank: 1,
      kind: "fact", class: "evidence" as const, status: "active", mesh_shape: "box", event_time: "2026-03-02",
      recorded_at: "2026-03-02T08:00:00Z", invalidated_at: null, content, line_number: 1,
      sources: [], pos_2d: { x: 0, y: 0, z: 0 }, pos_2_5d: { x: 0, y: 0, z: 0 }, pos_3d: { x: 0, y: 0, z: 0 },
    });
    const edge = (s: string, t2: string, relation: string, polarity = "positive") => ({
      source_id: s, target_id: t2, branch_id: "main", polarity, relation,
    });
    const scene = {
      nodes: [mk("a", "上游重试风暴"), mk("b", "连接池打满"), mk("c", "支付超时"), mk("x", "压测复现失败"),
        mk("p1", "流量突增"), mk("p2", "配置回滚")],
      edges: [
        edge("a", "b", "causes"),
        edge("x", "b", "falsifies", "negative"),
        edge("p1", "b", "causes"),
        edge("p2", "b", "supersedes", "negative"),
        edge("b", "c", "causes"),
      ],
    };
    const pivot = { branch_id: "what-if/pool", parent_branch_id: "main", pivot_node_id: "b",
      case_id: "ops", title: "扩容", hypothesis: "连接池翻倍", node_count: 1 };
    const cardFor = (lang: "zh" | "en") => {
      wb.currentLang = lang;
      const model = buildNodeDetailCardModel({
        node: scene.nodes[1],
        effectiveStatus: "active",
        projectMode: "decision_os",
        scene,
        pivotBranches: [pivot],
        activeSimBranchId: null,
        fileRelPath: "cases/ops.md",
        sources: [{ raw: "sources/pool.md#L1-L4", relPath: "sources/pool.md", startLine: 1, endLine: 4, label: "连接池监控 · L1-4" }],
      });
      return { model, layout: layoutNodeDetailCard(model, measure) };
    };
    const causalRowsOf = (layout: ReturnType<typeof layoutNodeDetailCard>) =>
      layout.sections.find((s) => s.id === "causal")!.rows;
    const sentences = (layout: ReturnType<typeof layoutNodeDetailCard>) =>
      causalRowsOf(layout)
        .filter((r) => r.hit?.kind === "relation")
        .map((r) => r.runs.map((run) => run.text).join(" "));

    const zh = cardFor("zh");
    assert.deepEqual(sentences(zh.layout), ["由 上游重试风暴 导致", "被 压测复现失败 证伪", "由 流量突增 导致", "导致 支付超时"]);
    const causalRows = causalRowsOf(zh.layout);
    for (const row of causalRows) {
      assert.equal(row.icon, undefined, "causal rows carry no arrow: the sentence says the direction");
      assert.equal(row.runs[0].x, zh.layout.padX, "a row starts at the card's left padding");
      for (let i = 1; i < row.runs.length; i++) {
        const prev = row.runs[i - 1];
        assert.ok(prev.x + prev.width + 4 <= row.runs[i].x, `"${row.runs[i].text}" follows "${prev.text}" with a gap`);
      }
    }
    const [causedRow, falsifiedRow] = causalRows;
    assert.notEqual(falsifiedRow.runs[0].color, causedRow.runs[0].color, "a negative relation's words take the danger tone");
    assert.equal(falsifiedRow.runs[0].color, falsifiedRow.runs[2].color);
    assert.equal(falsifiedRow.runs[1].color, causedRow.runs[1].color, "the peer keeps the body tone");

    const hiddenUpstream = causalRows.find((r) => r.runs[0].text === "另有 1 个上游节点");
    assert.ok(hiddenUpstream && hiddenUpstream.runs.length === 1);
    assert.equal(hiddenUpstream.tooltip, "被 #p2 配置回滚 取代", "omitted rows list the same sentences");
    const firstDownstream = causalRows.find((r) => r.hit?.kind === "relation" && r.hit.relation.direction === "out")!;
    assert.ok(firstDownstream.top >= hiddenUpstream.top + hiddenUpstream.height + 6, "a gap separates upstream from downstream");

    // A long peer is truncated so the closing verb still shows, and the row tooltip has the whole sentence
    const longPeer = "上游重试风暴导致连接池耗尽".repeat(4);
    const longModel = {
      ...zh.model,
      relations: { ...zh.model.relations, upstream: [{ ...zh.model.relations.upstream[0], peerSnippet: longPeer }] },
    };
    const longRow = causalRowsOf(layoutNodeDetailCard(longModel, measure))[0];
    assert.deepEqual([longRow.runs[0].text, longRow.runs[2].text], ["由", "导致"]);
    assert.ok(longRow.runs[1].text.endsWith("…"));
    const lastRun = longRow.runs[2];
    assert.ok(lastRun.x + lastRun.width <= zh.layout.width - zh.layout.padX + 0.01, "the verb stays inside the card");
    assert.equal(longRow.tooltip, `由 #a ${longPeer} 导致`);

    const en = cardFor("en");
    assert.deepEqual(sentences(en.layout), [
      "caused by 上游重试风暴",
      "falsified by 压测复现失败",
      "caused by 流量突增",
      "causes 支付超时",
    ]);
    assert.ok(causalRowsOf(en.layout).some((r) => r.runs[0].text === "More upstream: 1"));

    // 3. Peek counters say what they count, as a tooltip over the icon and the number
    wb.currentLang = "zh";
    assert.deepEqual(zh.layout.peekMeta?.counters.map((c) => [c.icon, c.run.text, c.run.tooltip]), [
      ["in", "4", "4 个上游节点"],
      ["out", "1", "1 个下游节点"],
      ["source", "1", "1 条来源"],
      ["branch", "1", "1 个平行推演"],
    ]);
    assert.deepEqual(en.layout.peekMeta?.counters.map((c) => c.run.tooltip), [
      "Upstream nodes: 4",
      "Downstream nodes: 1",
      "Sources: 1",
      "What-if branches: 1",
    ]);
    const tooltips: import("./index.ts").WorldCardTooltipHitBox[] = [];
    const noopCtx = new Proxy({ globalAlpha: 1 }, {
      get: (target, prop) => (prop === "globalAlpha" ? target.globalAlpha : () => {}),
      set: (target, prop, value) => {
        if (prop === "globalAlpha") target.globalAlpha = value;
        return true;
      },
    }) as unknown as CanvasRenderingContext2D;
    drawNodeDetailCardContent(noopCtx, zh, {
      left: 0, top: 0, alpha: 1, inspectMix: 0, accent: "#5AB8F5",
      hits: { originX: 100, originY: 200, scale: 1, isInteractive: true, sources: [], relations: [], whatIf: [], plugins: [], tooltips },
    });
    const inCounter = zh.layout.peekMeta!.counters[0];
    const inTip = tooltips.find((t) => t.key === "tip::peek-counter::b::in");
    assert.equal(inTip?.text, "4 个上游节点");
    assert.ok(inTip!.wx <= 100 + inCounter.iconX && inTip!.wx + inTip!.ww >= 100 + inCounter.run.x + inCounter.run.width,
      "the counter tooltip covers both the arrow and the number");
  } finally {
    wb.currentLang = previousLang;
  }
});

test("2D edge routing memo re-solves only when the edge or a nearby obstacle moves", async () => {
  const { computeObstacleAware2DSpline, resolveObstacleAware2DSplineMemoized } = await import("./index.ts");
  const midCard = { id: "mid", x: 420, y: 170, w: 228, h: 82 };
  const farCard = { id: "far", x: 2400, y: 1800, w: 228, h: 82 };
  const params = {
    sourceId: "a",
    targetId: "b",
    sx: 200,
    sy: 210,
    tx: 900,
    ty: 210,
    algo: "dag_layered" as const,
    obstacles: [midCard, farCard],
  };

  // First solve matches the unmemoized solver exactly and is not settled yet
  const first = resolveObstacleAware2DSplineMemoized(undefined, params);
  assert.deepEqual(first.ctrl, computeObstacleAware2DSpline(params));
  assert.equal(first.settled, false);

  // While the eased offsets are still travelling, every frame re-solves (hysteresis may walk the target)
  const travelling = { ...params, prevOffsets: { dC1x: 40, dC1y: 0, dC2x: -40, dC2y: 0 } };
  const midFlight = resolveObstacleAware2DSplineMemoized(first, travelling);
  assert.notStrictEqual(midFlight, first);
  assert.equal(midFlight.settled, false);

  // Once the offsets reach the route and re-solving returns it again, the route is settled
  const arrived = {
    ...params,
    prevOffsets: {
      dC1x: first.ctrl.c1x - params.sx,
      dC1y: first.ctrl.c1y - params.sy,
      dC2x: first.ctrl.c2x - params.tx,
      dC2y: first.ctrl.c2y - params.ty,
    },
  };
  const settled = resolveObstacleAware2DSplineMemoized(first, arrived);
  assert.deepEqual(settled.ctrl, first.ctrl);
  assert.equal(settled.settled, true);

  // A settled route is reused as-is, including through sub-0.5px easing tails
  assert.strictEqual(resolveObstacleAware2DSplineMemoized(settled, arrived), settled);
  assert.strictEqual(resolveObstacleAware2DSplineMemoized(settled, { ...arrived, sy: 210.1 }), settled);

  // An obstacle moving outside the edge's routing window does not re-route it
  const farMoved = { ...arrived, obstacles: [midCard, { ...farCard, y: 1900 }] };
  assert.strictEqual(resolveObstacleAware2DSplineMemoized(settled, farMoved), settled);

  // Moving an endpoint, a nearby card, a card into the window, or the layout re-solves to the fresh route
  for (const changed of [
    { ...arrived, ty: 260 },
    { ...arrived, obstacles: [{ ...midCard, y: 240 }, farCard] },
    { ...arrived, obstacles: [midCard, { ...farCard, x: 560, y: 300 }] },
    { ...arrived, algo: "radial_hub" as const },
  ]) {
    const next = resolveObstacleAware2DSplineMemoized(settled, changed);
    assert.notStrictEqual(next, settled);
    assert.equal(next.settled, false);
    assert.deepEqual(next.ctrl, computeObstacleAware2DSpline(changed));
  }
});

test("2D <-> 3D morph plan pins its anchor and starts every node under its 2D card", async () => {
  const { buildDimensionMorphPlan, resolveDimensionMorphCamera, PLAN_VIEW_PITCH } = await import("./index.ts");
  const zoom = 0.8;
  const pan2D = { x: 120, y: -40 };
  const anchor = { wx: 900, wy: 500, screenX: 640, screenY: 400 };
  const cards = [
    { key: "a::main", wx: 100, wy: 200 },
    { key: "b::main", wx: 640, wy: 460 },
    { key: "c::what-if/x", wx: -300, wy: 900 },
  ];
  const plan = buildDimensionMorphPlan({
    zoom,
    pan2D,
    anchor,
    lookAtX: 620,
    lookAtY: 320,
    endYaw: -0.14,
    endPitch: 0.72,
    cards,
  });

  // Overhead start: each node's ground position projects onto its 2D card center on screen
  const overhead = resolveDimensionMorphCamera(plan, 0);
  assert.equal(overhead.pitch, PLAN_VIEW_PITCH);
  assert.equal(overhead.yaw, 0);
  for (const card of cards) {
    const ground = plan.planNodePositions.get(card.key)!;
    const p = overhead.rig.projectPoint(ground.wx, ground.wy, 0);
    assert.ok(Math.abs(p.x * zoom + overhead.panX - ((card.wx + 114) * zoom + pan2D.x)) < 1e-6);
    assert.ok(Math.abs(p.y * zoom + overhead.panY - ((card.wy + 41) * zoom + pan2D.y)) < 1e-6);
  }

  // The anchor stays on its screen point through the whole tilt, which ends on the 3D pose
  for (const morph of [0, 0.25, 0.5, 0.75, 1]) {
    const cam = resolveDimensionMorphCamera(plan, morph);
    const a = cam.rig.projectPoint(anchor.wx, anchor.wy, 0);
    assert.ok(Math.abs(a.x * zoom + cam.panX - anchor.screenX) < 1e-6);
    assert.ok(Math.abs(a.y * zoom + cam.panY - anchor.screenY) < 1e-6);
  }
  const end = resolveDimensionMorphCamera(plan, 1);
  assert.ok(Math.abs(end.yaw - -0.14) < 1e-12);
  assert.ok(Math.abs(end.pitch - 0.72) < 1e-12);

  // An orbited end yaw tilts back to the nearest overhead heading instead of spinning around
  const orbited = resolveDimensionMorphCamera({ ...plan, endYaw: 2 * Math.PI + 0.3 }, 0);
  assert.ok(Math.abs(orbited.yaw - 2 * Math.PI) < 1e-12);
});

test("Sub-percent dimension morph keeps an elevated anchor fixed while zooming into volumetric 3D", async () => {
  const { resolveDimensionMorphCamera } = await import("./index.ts");
  const anchor = { wx: 120_000, wy: -54_000, wz: 880, screenX: 564, screenY: 366 };
  const plan = {
    zoom: 0.0004, zoom3D: 0.0064, pan2D: { x: 30, y: 40 }, anchor,
    lookAtX: 620, lookAtY: 320, sceneReach: 180_000, volumetric: true,
    endYaw: 0.18, endPitch: 0.24, endLookAtZ: 110,
  };
  // A 16× change doubles at each quarter of the logarithmic transition.
  for (const [i, expected] of [0.0004, 0.0008, 0.0016, 0.0032, 0.0064].entries()) {
    const cam = resolveDimensionMorphCamera(plan, i / 4);
    const p = cam.rig.projectPoint(anchor.wx, anchor.wy, anchor.wz);
    assert.ok(Math.abs(cam.zoom - expected) < 1e-12);
    assert.ok(Math.abs(p.x * cam.zoom + cam.panX - anchor.screenX) < 1e-6);
    assert.ok(Math.abs(p.y * cam.zoom + cam.panY - anchor.screenY) < 1e-6);
  }
  const end = resolveDimensionMorphCamera(plan, 1);
  assert.equal(end.zoom, plan.zoom3D);
  assert.equal(end.rig.lookAtZ, plan.endLookAtZ);
  assert.ok(Math.abs(end.rig.yaw - plan.endYaw) < 1e-12);
  assert.ok(Math.abs(end.rig.pitch - plan.endPitch) < 1e-12);
});

test("Right drawer assistant tab tool typography, tabs layout, and lateral spacing", () => {
  // 1. Tool tabs share single-source `MCP_CLIENT_SPECS` (PIT-02)
  const launchpadMarkup = readFileSync(
    new URL("./workbench/ui/AgentLaunchpadIsland.tsx", import.meta.url),
    "utf8",
  );
  assert.equal(INDEX_HTML.includes('data-tool-tab="prompt"'), false);
  assert.deepEqual(
    MCP_CLIENT_SPECS.map((spec) => spec.kind),
    ["prompt", "cursor", "dsh", "opencode", "codex", "pi"],
  );
  assert.ok(launchpadMarkup.includes("MCP_CLIENT_SPECS.map"));

  // 2. Default active tab is plain "Prompt" (no "(默认)" suffix or leading dot indicator), panel is active, and sliding tab pill exists
  assert.ok(launchpadMarkup.includes('useState<McpClientKind>("prompt")'));
  assert.equal(MCP_CLIENT_SPECS[0]?.launchpadTabLabelKey, "agent.toolPrompt");
  assert.ok(!INDEX_HTML.includes("Prompt (默认)") && !launchpadMarkup.includes("Prompt (默认)"));
  assert.ok(!INDEX_HTML.includes('class="ap-tab-dot"') && !launchpadMarkup.includes("ap-tab-dot"));
  assert.ok(launchpadMarkup.includes('className="ap-hijack-tab-slider"'));
  assert.ok(launchpadMarkup.includes("data-tool-panel={tab.kind}"));

  // 3. New tools DSH (uppercase) and OpenCode panels exist with their copy targets on the right of the command box
  const dshSpec = MCP_CLIENT_SPECS.find((spec) => spec.kind === "dsh");
  assert.equal(dshSpec?.shortName, "DSH");
  assert.equal(dshSpec?.name, "DSH (DeepSeek Harness)");
  assert.ok(MCP_CLIENT_SPECS.some((spec) => spec.kind === "opencode"));
  assert.ok(launchpadMarkup.includes("data-copy-mcp={tab.kind}"));
  assert.ok(launchpadMarkup.includes("ap-hijack-cmd-row"));

  // 4. Windsurf and explicit MCP recommendation copy are strictly removed
  assert.ok(!INDEX_HTML.includes("Windsurf") && !launchpadMarkup.includes("Windsurf"));
  assert.ok(!INDEX_HTML.includes("推荐使用外部 AI 工具") && !launchpadMarkup.includes("推荐使用外部 AI 工具"));

  // 5. Default prompt is a concise single-line English MCP setup prompt (no workspace inspection, no AGENTS.md)
  assert.ok(KEYSTAVE_VAULT_PROMPT.startsWith("Configure Keystave as a stdio MCP server"));
  assert.ok(KEYSTAVE_VAULT_PROMPT.includes('name: "keystave"'));
  assert.ok(KEYSTAVE_VAULT_PROMPT.includes('command: "keystave"'));
  assert.ok(KEYSTAVE_VAULT_PROMPT.includes('args: ["mcp"]'));
  assert.ok(!KEYSTAVE_VAULT_PROMPT.includes("./my-vault"));
  assert.ok(!KEYSTAVE_VAULT_PROMPT.includes("keystave_overview"));
  assert.ok(!KEYSTAVE_VAULT_PROMPT.includes("AGENTS.md"));
  assert.ok(!KEYSTAVE_VAULT_PROMPT.includes("\n"));

  // 5b. Zero-flag global workspace snippet by default & optional explicit vault path support
  assert.equal(
    buildMcpClientSnippet("cursor"),
    '{ "mcpServers": { "keystave": { "command": "keystave", "args": ["mcp"] } } }',
  );
  assert.equal(buildMcpClientSnippet("codex"), "codex mcp add keystave -- keystave mcp");
  assert.equal(resolveMcpWorkspaceVaultPath(null), "./my-vault");
  assert.equal(
    resolveMcpWorkspaceVaultPath({
      system_tray: { mcp_vault_path: "/Users/alice/KeystaveVault" },
    } as never),
    "/Users/alice/KeystaveVault",
  );
  assert.ok(
    buildMcpClientSnippet("prompt", "/Users/alice/KeystaveVault").includes(
      'args: ["mcp", "--vault", "/Users/alice/KeystaveVault"]',
    ),
  );
  assert.ok(
    buildMcpClientSnippet("cursor", "/Users/alice/KeystaveVault").includes(
      '"/Users/alice/KeystaveVault"',
    ),
  );
  assert.equal(
    buildMcpClientSnippet("codex", "/Users/alice/KeystaveVault"),
    "codex mcp add keystave -- keystave mcp --vault /Users/alice/KeystaveVault",
  );

  // 6. Generous lateral spacing, equal-height cmd row, faded tabs border, and smooth tab active transition
  assert.ok(WORKBENCH_CSS.includes("padding: 28px clamp(24px, 5.5vw, 40px) 36px"));
  assert.ok(WORKBENCH_CSS.includes("border: 1px solid rgba(255, 255, 255, 0.045)"));
  assert.ok(WORKBENCH_CSS.includes(".ap-hijack-tab-slider"));
  assert.ok(WORKBENCH_CSS.includes(".ap-hijack-cmd-row"));
  assert.ok(WORKBENCH_CSS.includes(".ap-hijack-tabs"));
  assert.ok(WORKBENCH_CSS.includes(".ap-hijack-panel"));

  // 7. Only one settings button retained and removed legacy fallback CSS stays absent
  assert.ok(!INDEX_HTML.includes('id="agent-hijack-open-mcp-btn"') && !launchpadMarkup.includes('id="agent-hijack-open-mcp-btn"'));
  assert.ok(launchpadMarkup.includes('id="agent-hijack-open-byok-btn"'));
  assert.equal(WORKBENCH_CSS.includes(".ap-hijack-fallback-bar"), false);
  assert.equal(WORKBENCH_CSS.includes(".ap-hijack-code-wrap"), false);
});

test("External-agent onboarding is MCP-only without AGENTS.md/CLAUDE.md rules injection", () => {
  const settingsMcpMarkup = readFileSync(
    new URL("./workbench/ui/SettingsMcpIsland.tsx", import.meta.url),
    "utf8",
  );
  const launchpadMarkup = readFileSync(
    new URL("./workbench/ui/AgentLaunchpadIsland.tsx", import.meta.url),
    "utf8",
  );
  assert.equal(INDEX_HTML.includes('data-tool-tab="rules"'), false);
  assert.equal(launchpadMarkup.includes('kind: "rules"'), false);
  assert.equal(launchpadMarkup.includes("data-write-project-rules"), false);
  assert.equal(launchpadMarkup.includes("AGENTS.md"), false);
  assert.equal(launchpadMarkup.includes("CLAUDE.md"), false);
  assert.equal(settingsMcpMarkup.includes('kind: "rules"'), false);
  assert.ok(launchpadMarkup.includes("data-copy-mcp={tab.kind}"));
  assert.ok(settingsMcpMarkup.includes("data-copy-mcp={row.kind}"));
});

test("Sidebar local directory filter pills and zero-indent flat file list (Option C)", async () => {
  const {
    buildSidebarFileTreeGroups,
    extractVaultFileBasename,
    filterSidebarVaultFiles,
    isSidebarFolderFilter,
    isSidebarFolderTier,
    resolveVaultFileFolderTier,
    stepSidebarFolderFilter,
    toggleSidebarFolderCollapsed,
  } = await import("./browserEntry.ts");

  assert.equal(extractVaultFileBasename("cases/2026-q2-search.md"), "2026-q2-search.md");
  assert.equal(extractVaultFileBasename("principles/core-principles.md"), "core-principles.md");
  assert.equal(extractVaultFileBasename("sources/2026-04-bench.md"), "2026-04-bench.md");

  assert.equal(resolveVaultFileFolderTier("case", "cases/a.md"), "cases");
  assert.equal(resolveVaultFileFolderTier("principle", "principles/b.md"), "principles");
  assert.equal(resolveVaultFileFolderTier("source", "sources/c.md"), "sources");
  assert.equal(isSidebarFolderTier("cases"), true);
  assert.equal(isSidebarFolderTier("other"), false);
  assert.equal(isSidebarFolderFilter("all"), true);
  assert.equal(isSidebarFolderFilter("sources"), true);
  assert.equal(isSidebarFolderFilter("other"), false);

  // Clicking a folder pill selects that folder; clicking the active folder pill again resets to "all"
  assert.equal(stepSidebarFolderFilter("all", "cases"), "cases");
  assert.equal(stepSidebarFolderFilter("cases", "cases"), "all");
  assert.equal(stepSidebarFolderFilter("cases", "sources"), "sources");
  assert.equal(stepSidebarFolderFilter("sources", "all"), "all");

  const sampleFiles = [
    { rel_path: "sources/2026-04-bench.md", id: "2026-04-bench", title: "Benchmark Log", kind: "source" },
    { rel_path: "cases/2026-q2-search.md", id: "2026-q2-search", title: "Q2 Search Migration", kind: "case" },
    { rel_path: "principles/core-principles.md", id: "core-principles", title: "Core Principles", kind: "principle" },
  ];

  const allItems = filterSidebarVaultFiles(sampleFiles, "proj-atlas", "all");
  assert.deepEqual(
    allItems.map((item) => [item.folderTier, item.relPath, item.scopedPath]),
    [
      ["cases", "cases/2026-q2-search.md", "proj-atlas/cases/2026-q2-search.md"],
      ["principles", "principles/core-principles.md", "proj-atlas/principles/core-principles.md"],
      ["sources", "sources/2026-04-bench.md", "proj-atlas/sources/2026-04-bench.md"],
    ],
  );

  const onlySources = filterSidebarVaultFiles(sampleFiles, "proj-atlas", "sources");
  assert.equal(onlySources.length, 1);
  assert.equal(onlySources[0]?.relPath, "sources/2026-04-bench.md");

  const initialCollapsed = new Set<"cases" | "principles" | "sources">();
  const afterCollapseSources = toggleSidebarFolderCollapsed(initialCollapsed, "sources");
  const groups = buildSidebarFileTreeGroups(sampleFiles, "proj-atlas", afterCollapseSources);
  assert.deepEqual(groups.map(group => group.labelI18nKey), [
    "sidebar.groupCases", "sidebar.groupPrinciples", "sidebar.groupSources",
  ]);

  assert.ok(!INDEX_HTML.includes('data-i18n="sidebar.docs"'));
  assert.ok(!INDEX_HTML.includes('class="ks-sidebar-action-dot'));
  assert.ok(!INDEX_HTML.includes('id="sidebar-chronicle-toggle-btn"'));
  const sidebarDocsChronicleMarkup = readFileSync(
    new URL("./workbench/ui/SidebarDocsIsland.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(sidebarDocsChronicleMarkup.includes('id="sidebar-chronicle-toggle-btn"'));
  assert.ok(WORKBENCH_CSS.includes(".tree-vault-root"));
  assert.ok(WORKBENCH_CSS.includes(".tree-scope-pills"));
  assert.ok(WORKBENCH_CSS.includes(".tree-scope-pill"));
  assert.ok(WORKBENCH_CSS.includes(".tree-scope-slider"));
  assert.ok(WORKBENCH_CSS.includes(".is-source-unextracted"));
  assert.ok(WORKBENCH_CSS.includes(".is-source-updated"));

  const { evaluateSourceExtractionStatus } = await import("./browserEntry.ts");
  // 1) Unextracted source (citedCount === 0)
  const unext = evaluateSourceExtractionStatus("sources/2026-04-bench.md", "2026-04-bench", [], []);
  assert.equal(unext.state, "unextracted");
  assert.equal(unext.badgeClass, "is-source-unextracted");
  assert.equal(unext.badgeText.zh, "待提炼");

  // 2) Extracted source (citedCount > 0, no newer source mutation)
  const ext = evaluateSourceExtractionStatus(
    "sources/2026-04-bench.md",
    "2026-04-bench",
    [{ branch_id: "main", case_id: "2026-q2-search", sources: ["sources/2026-04-bench.md#L3-L8"] }],
    [
      { id: 12, file_path: "cases/2026-q2-search.md" },
      { id: 10, file_path: "sources/2026-04-bench.md" },
    ],
  );
  assert.equal(ext.state, "extracted");
  assert.equal(ext.badgeClass, "is-source-ref");
  assert.equal(ext.badgeText.zh, "已提炼 1");

  // 3) Updated after extraction (source file mutated after latest citing case mutation)
  const updated = evaluateSourceExtractionStatus(
    "sources/2026-04-bench.md",
    "2026-04-bench",
    [{ branch_id: "main", case_id: "2026-q2-search", sources: ["sources/2026-04-bench.md#L3-L8"] }],
    [
      { id: 15, file_path: "sources/2026-04-bench.md" },
      { id: 12, file_path: "cases/2026-q2-search.md" },
    ],
  );
  assert.equal(updated.state, "updated_pending");
  assert.equal(updated.badgeClass, "is-source-updated");
  assert.equal(updated.badgeText.zh, "有更新 @1");
});

test("Low-Intrusion Strong Timeline: section-heading date inheritance, chronological time bands, and sidebar Chronicle Stream", async () => {
  const {
    buildSidebarChronicleGroups,
    computeTerritoryChronologicalTimeBands,
    extractDateFromSectionHeading,
    extractSectionHeadingByNodeIdFromMarkdown,
    formatTimeBandRangeLabel,
    isSidebarDocsViewMode,
    resolveEffectiveNodeEventTime,
    toggleSidebarChronicleViewMode,
  } = await import("./browserEntry.ts");

  // 1. Section-heading date extraction & inheritance priority
  assert.equal(extractDateFromSectionHeading("2026-06-18 立项复盘"), "2026-06-18");
  assert.equal(extractDateFromSectionHeading("2026/06/05 · 尽调纪要"), "2026-06-05");
  assert.equal(extractDateFromSectionHeading("2026.07.12 阶段评审"), "2026-07-12");
  assert.equal(extractDateFromSectionHeading("2026-08 架构演进"), "2026-08");
  assert.equal(extractDateFromSectionHeading("2026年6月9日 关键决策"), "2026-06-09");
  assert.equal(extractDateFromSectionHeading("2026年11月 里程碑"), "2026-11");
  assert.equal(extractDateFromSectionHeading("核心问题与背景"), null);

  // Priority: Explicit @date > Section Heading > null (never fake epoch 1970-01-01)
  assert.equal(
    resolveEffectiveNodeEventTime("2026-06-20", "2026-06-18 立项复盘"),
    "2026-06-20",
  );
  assert.equal(
    resolveEffectiveNodeEventTime("", "2026-06-18 立项复盘"),
    "2026-06-18",
  );
  assert.equal(
    resolveEffectiveNodeEventTime("1970-01-01", "2026-06-18 立项复盘"),
    "2026-06-18",
  );
  assert.equal(resolveEffectiveNodeEventTime("", "无日期章节"), null);

  const sampleMd = [
    "## 2026-06-18 初始假设",
    "- [fact] #f-101 尽调访谈记录",
    "- [note] #n-201 @2026-06-19 显式日期覆盖章节日期",
    "## 无时间锚点章节",
    "- [decision] #d-301 待定时间动作",
  ].join("\n");
  const headingMap = extractSectionHeadingByNodeIdFromMarkdown(sampleMd);
  assert.equal(headingMap.get("f-101"), "2026-06-18 初始假设");
  assert.equal(headingMap.get("n-201"), "2026-06-18 初始假设");
  assert.equal(headingMap.get("d-301"), "无时间锚点章节");

  // 2. Chronological layout time bands & dedicated rightmost Undated column
  const mockVec = { x: 0, y: 0, z: 0 };
  const mockNodes = [
    {
      node_id: "#f-101",
      case_id: "case-a",
      branch_id: "main",
      kind: "fact",
      class: "evidence" as const,
      rank: 1,
      track: "Core",
      status: "active",
      content: "尽调访谈记录",
      event_time: "2026-06-18",
      recorded_at: "2026-06-18",
      invalidated_at: null,
      mesh_shape: "cube",
      pos_2d: mockVec,
      pos_2_5d: mockVec,
      pos_3d: mockVec,
      line_number: 2,
      sources: [],
    },
    {
      node_id: "#n-201",
      case_id: "case-a",
      branch_id: "main",
      kind: "note",
      class: "claim" as const,
      rank: 2,
      track: "Core",
      status: "active",
      content: "显式日期覆盖章节日期",
      event_time: "2026-06-19",
      recorded_at: "2026-06-19",
      invalidated_at: null,
      mesh_shape: "cube",
      pos_2d: mockVec,
      pos_2_5d: mockVec,
      pos_3d: mockVec,
      line_number: 3,
      sources: [],
    },
    {
      node_id: "#d-301",
      case_id: "case-a",
      branch_id: "main",
      kind: "decision",
      class: "decision" as const,
      rank: 4,
      track: "Core",
      status: "stale",
      content: "待定时间动作",
      event_time: "",
      recorded_at: "",
      invalidated_at: null,
      mesh_shape: "cube",
      pos_2d: mockVec,
      pos_2_5d: mockVec,
      pos_3d: mockVec,
      line_number: 5,
      sources: [],
    },
  ];
  const nodesWithCoords = [
    { node: mockNodes[0]!, wx: -240, wy: -60 },
    { node: mockNodes[1]!, wx: 60, wy: 20 },
    { node: mockNodes[2]!, wx: 360, wy: 60 },
  ];

  const bands = computeTerritoryChronologicalTimeBands(
    nodesWithCoords,
    { minX: -320, maxX: 640 },
    "2d",
    "未标注时间",
  );
  assert.equal(bands.length, 3);
  assert.equal(bands[0]?.label, "2026-06-18");
  assert.equal(bands[0]?.isUndated, false);
  assert.equal(bands[0]?.minX, -312);
  assert.equal(bands[0]?.contentMinX, -240);
  assert.equal(bands[1]?.label, "2026-06-19");
  assert.equal(bands[1]?.isUndated, false);
  assert.equal(bands[1]?.contentMinX, 60);
  assert.equal(bands[2]?.label, "未标注时间");
  assert.equal(bands[2]?.isUndated, true);
  assert.equal(bands[2]?.maxX, 632);
  assert.equal(bands[2]?.contentMinX, 360);

  const sameDateBands3d = computeTerritoryChronologicalTimeBands(
    [
      { node: mockNodes[0]!, wx: 100, wy: 50 },
      { node: { ...mockNodes[1]!, event_time: "2026-06-18" }, wx: 360, wy: 50 },
    ],
    { minX: 10, maxX: 450 },
    "3d",
    "未标注时间",
  );
  assert.equal(sameDateBands3d.length, 1);
  assert.equal(sameDateBands3d[0]?.label, "2026-06-18");
  assert.equal(sameDateBands3d[0]?.minX, 28);
  assert.equal(sameDateBands3d[0]?.maxX, 432);
  assert.deepEqual(formatTimeBandRangeLabel(["2026-06-01", "2026-06-15"], "未标注时间"), {
    label: "2026-06-01 ~ 06-15",
    isUndated: false,
  });

  // 3. Sidebar Chronicle Stream reverse-chronological grouping & standalone toggle
  assert.equal(isSidebarDocsViewMode("files"), true);
  assert.equal(isSidebarDocsViewMode("chronicle"), true);
  assert.equal(isSidebarDocsViewMode("other"), false);
  assert.equal(toggleSidebarChronicleViewMode("files"), "chronicle");
  assert.equal(toggleSidebarChronicleViewMode("chronicle"), "files");

  const chronicleNodes = [
    {
      ...mockNodes[0]!,
      event_time: "", // inherits 2026-06-18 from headingMap!
    },
    mockNodes[1]!,
    mockNodes[2]!,
  ];
  const chronicleGroups = buildSidebarChronicleGroups(
    chronicleNodes,
    [{ rel_path: "cases/case-a.md", id: "case-a", title: "Case A", kind: "case" }],
    "main",
    headingMap,
  );
  assert.equal(chronicleGroups.length, 3);
  assert.equal(chronicleGroups[0]?.dateKey, "2026-06-19");
  assert.equal(chronicleGroups[0]?.items[0]?.cleanId, "n-201");
  assert.equal(chronicleGroups[1]?.dateKey, "2026-06-18");
  assert.equal(chronicleGroups[1]?.items[0]?.cleanId, "f-101");
  assert.equal(chronicleGroups[2]?.isUndated, true);
  assert.equal(chronicleGroups[2]?.items[0]?.cleanId, "d-301");

  assert.ok(WORKBENCH_CSS.includes(".tree-view-mode-switch"));
  assert.ok(WORKBENCH_CSS.includes(".tree-view-mode-btn"));
  assert.ok(
    WORKBENCH_CSS.includes(".ks-sidebar-action-btn.tree-view-mode-btn:hover:not(:disabled):not(.active)"),
    "chronicle toggle hover style must not override active highlight when cursor stays on the button",
  );
  assert.ok(
    WORKBENCH_CSS.includes(".ks-sidebar-action-btn.tree-view-mode-btn.active:hover:not(:disabled)"),
    "active chronicle toggle preserves sky accent tint while hovered",
  );
  assert.ok(WORKBENCH_CSS.includes(".chronicle-date-group-header"));
  assert.ok(WORKBENCH_CSS.includes(".chronicle-node-item"));
});

test("reveal-in-file-manager labels and icons adapt to macOS Finder, Windows Explorer, and Linux File Manager", async () => {
  const { resolveDesktopOsPlatform, resolveFileManagerIconSvg, resolveI18nText } = await import("./index.ts");

  assert.equal(resolveDesktopOsPlatform({ hostChrome: "mac-overlay" }), "macos");
  assert.equal(resolveDesktopOsPlatform({ platform: "MacIntel", userAgent: "Mozilla/5.0 (Macintosh)" }), "macos");
  assert.equal(resolveDesktopOsPlatform({ platform: "Win32", userAgent: "Mozilla/5.0 (Windows NT 10.0)" }), "windows");
  assert.equal(resolveDesktopOsPlatform({ platform: "Linux x86_64", userAgent: "Mozilla/5.0 (X11; Linux x86_64)" }), "linux");

  assert.ok(resolveFileManagerIconSvg("macos").includes('data-mgc="mgc_finder_line"'));
  assert.ok(resolveFileManagerIconSvg("macos").includes("#2A8AF6"));
  assert.ok(resolveFileManagerIconSvg("windows").includes('data-mgc="mgc_explorer_line"'));
  assert.ok(resolveFileManagerIconSvg("windows").includes("#0078D4"));
  assert.ok(resolveFileManagerIconSvg("linux").includes('data-mgc="mgc_folder_open_line"'));
  assert.ok(INDEX_HTML.includes('id="top-reveal-project-btn"') && INDEX_HTML.includes('data-mgc="mgc_finder_line"') && INDEX_HTML.includes("#2A8AF6"));

  assert.equal(resolveI18nText("zh", "top.revealFolderBtn", "macos"), "在 Finder 中打开");
  assert.equal(resolveI18nText("en", "top.revealFolderBtn", "macos"), "Open in Finder");
  assert.equal(resolveI18nText("zh", "tree.ctxRevealInFinder", "macos"), "在 Finder 中显示");
  assert.equal(resolveI18nText("en", "tree.ctxRevealInFinder", "macos"), "Reveal in Finder");

  assert.equal(resolveI18nText("zh", "top.revealFolderBtn", "windows"), "在资源管理器中打开");
  assert.equal(resolveI18nText("en", "top.revealFolderBtn", "windows"), "Open in Explorer");
  assert.equal(resolveI18nText("zh", "tree.ctxRevealInFinder", "windows"), "在文件资源管理器中显示");
  assert.equal(resolveI18nText("en", "tree.ctxRevealInFinder", "windows"), "Reveal in File Explorer");

  assert.equal(resolveI18nText("zh", "top.revealFolderBtn", "linux"), "在文件管理器中打开");
  assert.equal(resolveI18nText("en", "top.revealFolderBtn", "linux"), "Open in File Manager");
  assert.equal(resolveI18nText("zh", "tree.ctxRevealInFinder", "linux"), "在文件管理器中显示");
  assert.equal(resolveI18nText("en", "tree.ctxRevealInFinder", "linux"), "Open Containing Folder");
});




test("the tray's MCP check is a read-only tools/list and reports what the server answered", () => {
  const rpc = buildMcpSelfCheckRpc(42) as {
    id: number;
    method: string;
    params: { _meta: Record<string, unknown>; name?: string };
  };
  assert.equal(rpc.id, 42);
  assert.equal(rpc.method, "tools/list");
  assert.equal(rpc.params.name, undefined, "the check must not call a tool");
  assert.equal(rpc.params._meta["io.modelcontextprotocol/protocolVersion"], "2026-07-28");
  assert.ok(rpc.params._meta["io.modelcontextprotocol/clientCapabilities"]);

  assert.deepEqual(
    summarizeMcpSelfCheck({ jsonrpc: "2.0", id: 42, result: { tools: [{ name: "a" }, { name: "b" }] } }, null),
    { ok: true, toolCount: 2 },
  );
  assert.deepEqual(
    summarizeMcpSelfCheck({ jsonrpc: "2.0", id: 42, error: { code: -32022, message: "Unsupported protocol version" } }, null),
    { ok: false, message: "Unsupported protocol version" },
  );
  assert.deepEqual(summarizeMcpSelfCheck(null, "bridge down"), { ok: false, message: "bridge down" });
  assert.equal(summarizeMcpSelfCheck(null, null).ok, false);
});

test("the HUD offers no simulated external-agent write", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.ok(!html.includes("data-sim-ext"));
  assert.ok(!html.includes("模拟外部 Agent 写入"));
  const tray = readFileSync(new URL("./workbench/tray/systemTray.ts", import.meta.url), "utf8");
  assert.ok(!tray.includes('name: "keystave_upsert"'), "the tray check must not write to the vault");
});

test("HUD runtime code never falls back to the starter sample's ids (PIT-37)", () => {
  // Tests and comments may name sample ids.
  const SAMPLE_LITERALS = [
    '"f-101"',
    '"#f-101"',
    '"#d-401"',
    '"#prin-001"',
    '"2025-w-partnership"',
    '"sources/2026-06-17-w-meeting.md"',
    '"w-supply-crisis"',
    '"2026-q4-strategy"',
    '"d-new"',
    '"#prin-new"',
    '"2026-06-17"',
  ];
  const root = new URL("./", import.meta.url);
  const offenders: string[] = [];
  const walk = (dir: URL) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        walk(new URL(`${entry.name}/`, dir));
        continue;
      }
      if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) continue;
      const fileUrl = new URL(entry.name, dir);
      const code = readFileSync(fileUrl, "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:])\/\/.*$/gm, "$1");
      for (const literal of SAMPLE_LITERALS) {
        if (code.includes(literal) || code.includes(literal.replace(/"/g, "`"))) {
          offenders.push(`${fileUrl.pathname.split("/src/")[1]}: ${literal}`);
        }
      }
    }
  };
  walk(root);
  assert.deepEqual(offenders, []);
});

test("HUD runtime code dates writes locally and never targets the scene's first node (PIT-35, PIT-37)", () => {
  const FORBIDDEN = [
    { what: "a UTC calendar day", pattern: /toISOString\(\)\.slice\(0,\s*10\)/ },
    { what: "the scene's first node", pattern: /scene\.nodes\[0\]/ },
  ];
  const root = new URL("./", import.meta.url);
  const offenders: string[] = [];
  const walk = (dir: URL) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        walk(new URL(`${entry.name}/`, dir));
        continue;
      }
      if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) continue;
      const fileUrl = new URL(entry.name, dir);
      const code = readFileSync(fileUrl, "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:])\/\/.*$/gm, "$1");
      for (const { what, pattern } of FORBIDDEN) {
        if (pattern.test(code)) offenders.push(`${fileUrl.pathname.split("/src/")[1]}: ${what}`);
      }
    }
  };
  walk(root);
  assert.deepEqual(offenders, []);
});

test("the canvas shows a node at a scrubber date only once it was recorded and had happened (storage §5, PIT-36)", async () => {
  const { dayOf, isNodeKnownAsOf, statusAsOf } = await import("./workbench/canvas/asOfTime.ts");
  const node = (event_time: string | null, recorded_at: string, extra: { status?: string; invalidated_at?: string | null } = {}) => ({
    status: extra.status ?? "active",
    event_time,
    recorded_at,
    invalidated_at: extra.invalidated_at ?? null,
  });

  assert.equal(dayOf(" 2026-06-15T23:30:00Z"), "2026-06-15");
  // Live shows everything.
  assert.equal(isNodeKnownAsOf(node("2026-07-01", "2026-07-02"), null), true);
  // Happened and recorded by the day.
  assert.equal(isNodeKnownAsOf(node("2026-06-10", "2026-06-12"), "2026-06-15"), true);
  // Written today about last month: the vault did not know it yet (the old `OR` rule showed it).
  assert.equal(isNodeKnownAsOf(node("2026-06-10", "2026-07-01"), "2026-06-15"), false);
  // Recorded early but dated later: it had not happened yet (the old rule showed it too).
  assert.equal(isNodeKnownAsOf(node("2026-06-20", "2026-06-01"), "2026-06-15"), false);
  // No event time: recorded_at alone decides, compared by day, so a timestamp on the day counts.
  assert.equal(isNodeKnownAsOf(node(null, "2026-06-15T09:30:00Z"), "2026-06-15"), true);
  assert.equal(isNodeKnownAsOf(node(null, "1970-01-01T00:00:00Z"), "2026-06-15"), true);
  assert.equal(isNodeKnownAsOf(node(null, "1970-01-01T00:00:00Z"), "1969-12-31"), true);
  assert.equal(isNodeKnownAsOf(node(null, "2026-06-16"), "2026-06-15"), false);

  // A falsification after the scrubber day is not yet in effect; on the day it is.
  const falsified = node("2026-06-01", "2026-06-01", { status: "falsified", invalidated_at: "2026-06-20T08:00:00Z" });
  assert.equal(statusAsOf(falsified, "2026-06-15"), "active");
  assert.equal(statusAsOf(falsified, "2026-06-20"), "falsified");
  assert.equal(statusAsOf(falsified, null), "falsified");
  assert.equal(statusAsOf({ ...falsified, invalidated_at: null }, "2026-06-21"), "active");

  // Both canvas passes use the shared predicate instead of their own date comparisons.
  for (const file of ["sceneStatic.ts", "sceneBounds.ts"]) {
    const code = readFileSync(new URL(`./workbench/canvas/${file}`, import.meta.url), "utf8");
    assert.match(code, /isNodeKnownAsOf\(n, scrubDate\)/, file);
    assert.doesNotMatch(code, /recorded_at > scrubDate/, file);
  }
});

test("the canvas and Core agree on daily visibility, cascading stale and revalidation", async () => {
  const { isNodeKnownAsOf, statusAsOf } = await import("./workbench/canvas/asOfTime.ts");
  const { buildTimelinePoints } = await import("./workbench/dock/timeline.ts");
  const fixture: {
    nodes: Record<string, import("./workbench/canvas/asOfTime.ts").AsOfTimeNode>;
    slices: { at: string | null; visible: Record<string, string> }[];
  } = JSON.parse(readFileSync(new URL("../../../tests/history-slices.json", import.meta.url), "utf8"));

  for (const { at, visible } of fixture.slices) {
    const actual = Object.fromEntries(Object.entries(fixture.nodes)
      .filter(([, node]) => isNodeKnownAsOf(node, at))
      .map(([id, node]) => [id, statusAsOf(node, at)]));
    assert.deepEqual(actual, visible, at ?? "live");
  }

  // File scope may hide the direct cause. Keep the dependent's transitions navigable.
  const points = buildTimelinePoints(
    [{ ...fixture.nodes.outcome, node_id: "outcome", kind: "outcome", class: "outcome", content: "Outcome" }],
    { liveTick: "Live", liveSummary: "All" },
  );
  assert.deepEqual(points.map(p => p.date), ["2026-01-05", "2026-01-10", "2026-01-12", "2026-01-14", null]);
  assert.deepEqual(points.map(p => p.falsifiedCount), [0, 0, 0, 0, 0]);

  // Edges must read the same historical status as the nodes at their endpoints.
  for (const file of ["workflow2d/edges2d.ts", "sandbox3d/edges3d.ts"]) {
    const code = readFileSync(new URL(`./workbench/canvas/${file}`, import.meta.url), "utf8");
    assert.match(code, /resolveBatchEdgeColors\(item,/, file);
    assert.doesNotMatch(code, /(source|target)Status: \w+\.node\.status/, file);
  }
  const { resolveBatchEdgeColors } = await import("./workbench/canvas/edgeBatchColors.ts");
  const item = {
    edgeMeta: { edge: { branch_id: "main", relation: "supports" } } as import("./workbench/canvas/sceneStatic.ts").EdgeStaticMeta,
    s: { smoothAccent: "#FF0000", effectiveStatus: "active" },
    tNode: { smoothAccent: "#0000FF", effectiveStatus: "active" },
  };
  const colors = () => resolveBatchEdgeColors(item, false, "#999999", "#EEEEEE", 1);
  const active = colors();
  assert.equal(colors(), active);
  item.s.effectiveStatus = "stale";
  assert.equal(colors().midHex, item.tNode.smoothAccent);
  item.s.effectiveStatus = "active";
  item.tNode.effectiveStatus = "falsified";
  assert.equal(colors().midHex, item.s.smoothAccent);
  item.tNode.effectiveStatus = "active";
  assert.deepEqual(colors(), active);
});

test("timeline points come from the scene alone: no sample dates, real live counts", async () => {
  const { buildTimelinePoints } = await import("./workbench/dock/timeline.ts");
  const labels = { liveTick: "Latest", liveSummary: "All of it" };
  const n = (
    node_id: string,
    kind: string,
    event_time: string | null,
    recorded_at: string,
    extra: { status?: string; invalidated_at?: string | null; content?: string } = {},
  ) => ({
    node_id,
    kind,
    class: (
      kind === "fact"
        ? "evidence"
        : kind === "decision"
          ? "decision"
          : kind === "outcome"
            ? "outcome"
            : "claim"
    ) as import("./types.ts").NodeClass,
    status: extra.status ?? "active",
    event_time,
    recorded_at,
    invalidated_at: extra.invalidated_at ?? null,
    content: extra.content ?? "",
  });

  // An empty vault has only the live point, with nothing counted.
  assert.deepEqual(buildTimelinePoints([], labels), [
    { date: null, label: "Latest", summary: "All of it", factCount: 0, noteCount: 0, decisionCount: 0, falsifiedCount: 0, nodeIds: ["ALL"] },
  ]);

  const points = buildTimelinePoints(
    [
      n("#f-1", "fact", "2026-09-01", "2026-09-02", { content: "Supplier slipped @entity:Acme @time:2026-09-01" }),
      n("f-2", "fact", null, "2026-09-03T10:00:00Z", { status: "falsified", invalidated_at: "2026-09-05" }),
      n("d-1", "decision", "2026-09-01", "2026-09-01"),
      n("o-1", "outcome", "2026-09-03", "2026-09-03"),
      n("n-1", "note", null, "1970-01-01T00:00:00Z", { content: "Undated thought" }),
    ],
    labels,
  );
  assert.deepEqual(
    points.map((p) => p.date),
    ["2026-09-01", "2026-09-03", "2026-09-05", null],
    "one point per day something happened or was invalidated; no sample dates, no 1970 tick",
  );
  const [sep1, sep3, sep5, live] = points;
  assert.deepEqual(
    { label: sep1.label, summary: sep1.summary, facts: sep1.factCount, decisions: sep1.decisionCount, ids: sep1.nodeIds },
    { label: "09-01", summary: "Supplier slipped", facts: 1, decisions: 1, ids: ["#f-1", "#d-1"] },
  );
  assert.deepEqual([sep3.factCount, sep3.decisionCount, sep3.noteCount], [1, 1, 0]);
  assert.deepEqual([sep5.falsifiedCount, sep5.nodeIds], [1, ["#f-2"]]);
  assert.deepEqual(
    [live.factCount, live.noteCount, live.decisionCount, live.falsifiedCount, live.nodeIds],
    [2, 1, 2, 1, ["ALL"]],
    "the live point counts the scene, not a fixed 40/30/30 split",
  );

  const i18nSource = readFileSync(new URL("./workbench/core/i18n.ts", import.meta.url), "utf8");
  assert.doesNotMatch(i18nSource, /TIMELINE_SUMMARIES_I18N|2026-06-/, "no summaries keyed to sample dates");
});

test("HUD dates follow the local calendar, not UTC (PIT-35)", async (t) => {
  const { localDateString } = await import("./lib/localDate.ts");
  const { createDocDefaults } = await import("./workbench/editor/createDocModel.ts");
  const previousTz = process.env.TZ;
  try {
    // UTC+14: noon UTC on 2026-11-10 is already the 11th locally.
    process.env.TZ = "Pacific/Kiritimati";
    const noonUtc = Date.parse("2026-11-10T12:00:00Z");
    assert.equal(new Date(noonUtc).toISOString().slice(0, 10), "2026-11-10");
    assert.equal(localDateString(new Date(noonUtc)), "2026-11-11");

    t.mock.timers.enable({ apis: ["Date"], now: noonUtc });
    assert.equal(localDateString(), "2026-11-11");
    const atItems = resolveKeystaveEditorCompletions({ linePrefix: "- [fact] @", modeId: "decision_os" });
    assert.equal(atItems[0]?.label, "@2026-11-11", "the editor's @today offers the local day");
    t.mock.timers.reset();
  } finally {
    if (previousTz === undefined) delete process.env.TZ;
    else process.env.TZ = previousTz;
  }

  // The create-document defaults are dated by the caller's local day; no fixed year or sample slug.
  assert.deepEqual(createDocDefaults("en", "2027-01-02", 3), {
    title: "2027-01-02 Document #3",
    slug: "2027-01-02-doc-3",
    fallbackSlug: "2027-01-02-doc",
  });
  assert.deepEqual(createDocDefaults("zh", "2027-01-02", 1), {
    title: "2027-01-02 新建文档 #1",
    slug: "2027-01-02-doc-1",
    fallbackSlug: "2027-01-02-doc",
  });
  for (const [file, pattern] of [
    ["workbench/ui/CreateDocDialog.tsx", /localDateString\(\)/],
  ] as const) {
    assert.match(readFileSync(new URL(`./${file}`, import.meta.url), "utf8"), pattern, file);
  }
});

test("writes with no target stay empty instead of using a sample id or the first node (PIT-37)", async () => {
  const { buildAgentNoteSource, captureExecution } = await import("./workbench/agent/agentWriteModel.ts");
  const { activeProjectDisplayLabel, vaultPathLabel } = await import("./workbench/editor/createDocModel.ts");
  const { resolveWhatIfFormPivot } = await import("./diffAndWhatIf.ts");

  // Save as Note links the open case, else none (the host decides), never a sample case.
  const note = buildAgentNoteSource({ topic: "Pricing", reply: "Hold", lang: "en", today: "2026-11-10", stamp: "ab12" });
  assert.equal(note.source_id, "2026-11-10-agent-note-ab12");
  assert.equal("linked_case_id" in note, false);
  assert.match(note.content, /^## 讨论摘录 \(2026-11-10\)/);
  assert.equal(
    buildAgentNoteSource({ topic: "Pricing", reply: "Hold", lang: "en", today: "2026-11-10", stamp: "ab12", openCaseId: "q4-plan" })
      .linked_case_id,
    "q4-plan",
  );

  // The assistant reports the ids the host wrote, or none, never `d-new` / `#prin-new`.
  const receipt = {
    project_id: "project", branch_id: "main" as const, case_id: "q4-plan", file_path: "cases/q4-plan.md",
    upserted_node_ids: ["a-1", "#b-2"], mutation_id: "mut-capture",
  };
  const capture = captureExecution(receipt, "Hold");
  assert.deepEqual(capture.node_ids, ["a-1", "b-2"]);
  assert.equal(capture.node_id, "b-2");
  assert.equal(capture.mutation_id, "mut-capture");
  assert.equal(captureExecution({ ...receipt, upserted_node_ids: [] }, "Hold").node_id, null);

  // Paths show the human-facing project name (never raw `<slug>-<6hex>` when name exists) and no invented project when empty.
  assert.equal(
    activeProjectDisplayLabel({
      active_project_id: "proj-8f3a2c",
      projects: [{ project_id: "proj-8f3a2c", name: "个人主库" }],
    }),
    "个人主库",
  );
  assert.equal(activeProjectDisplayLabel({ active_project_id: "", projects: [] }), "");
  assert.equal(vaultPathLabel("proj-a", "cases/x.md"), "proj-a/cases/x.md");
  assert.equal(vaultPathLabel("", "cases/x.md"), "cases/x.md");
  assert.equal(vaultPathLabel(undefined, "sources/"), "sources/");

  // The create-what-if form starts on the given or focused mainline node, else asks.
  assert.equal(resolveWhatIfFormPivot("#d-2", "f-1", ["#f-1", "#d-2"]), "d-2");
  assert.equal(resolveWhatIfFormPivot(undefined, "#f-1", ["#f-1", "#d-2"]), "f-1");
  assert.equal(resolveWhatIfFormPivot("w-hyp-01", "gone", ["#f-1", "#d-2"]), "", "not the first mainline node");
  assert.equal(resolveWhatIfFormPivot(undefined, null, []), "");

  // A branch whose steps link nowhere outside it has no pivot, not the scene's first mainline node.
  const inferred = resolveWhatIfBranchesByPivot(["what-if/loose"], undefined, [
    { node_id: "f-1", branch_id: "main", case_id: "c" },
    { node_id: "w-hyp-01", branch_id: "what-if/loose", case_id: "c" },
  ]);
  assert.equal(inferred.details.find((d) => d.branch_id === "what-if/loose")?.pivot_node_id, "");
  assert.equal(inferred.byPivotNodeId.size, 0);

  // The forms send what they show: no first-node fallback, no sample decision text.
  const modals = readFileSync(new URL("./workbench/dock/whatIfModals.ts", import.meta.url), "utf8");
  const dialogs = readFileSync(new URL("./workbench/ui/WhatIfDialogs.tsx", import.meta.url), "utf8");
  for (const code of [modals, dialogs]) {
    assert.doesNotMatch(code, /分阶段签署里程碑协议|Sign staged milestone contract|mainNodes\[0\]/);
  }
  assert.match(dialogs, /t\("whatif\.pivotRequired"\)/);
  assert.match(dialogs, /t\("whatif\.pivotPlaceholder"\)/);
});

test("agent conversation bar and menu: one switcher, one new button, a body-level menu", async () => {
  const { I18N } = await import("./browserEntry.ts");
  const panelStart = INDEX_HTML.indexOf('id="agent-panel-view"');
  const bar = INDEX_HTML.slice(INDEX_HTML.indexOf('id="agent-conversation-bar"'), INDEX_HTML.indexOf('id="agent-chat-feed"'));
  assert.ok(panelStart > 0 && INDEX_HTML.indexOf('id="agent-conversation-bar"') > panelStart, "the bar sits inside the agent panel");
  assert.match(bar, /id="agent-conversations-btn"[^>]*aria-haspopup="menu"[^>]*aria-controls="agent-conversation-menu"/);
  assert.match(bar, /id="agent-conversation-title"/);
  assert.match(bar, /id="agent-conv-new-btn"[^>]*data-i18n-title="agent.newConversation"/);
  assert.doesNotMatch(bar, /data-i18n="[^"]*"[^>]*id="agent-conversation-title"|id="agent-conversation-title"[^>]*data-i18n=/, "the title is rendered, not translated over");

  // The drawer translates its views, so a fixed menu inside it would be misplaced:
  // `#agent-conversation-menu` portals into `#ks-react-portal` after `</main>` via `AgentMenusIsland.tsx` (PIT-02).
  assert.equal(INDEX_HTML.includes('id="agent-conversation-menu"'), false);
  assert.ok(INDEX_HTML.indexOf('id="ks-react-portal"') > INDEX_HTML.indexOf("</main>"), "the portal sits outside the drawer");
  const agentMenuMarkup = readFileSync(
    new URL("./workbench/ui/AgentMenusIsland.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(agentMenuMarkup.includes('id="agent-conversation-menu"'));
  assert.match(WORKBENCH_CSS, /\.ap-conv-menu \{[^}]*position: fixed;/);
  assert.match(WORKBENCH_CSS, /\.ap-conv-search:focus-within \{[^}]*border-color:/);
  assert.match(WORKBENCH_CSS, /\.ap-conv-dot \{[^}]*width: 5px;[^}]*height: 5px;/);
  assert.doesNotMatch(WORKBENCH_CSS, /\.ap-conv-[a-z-]+[^{]*\{[^}]*border-left:/, "no left-edge highlight on conversation rows");
  assert.match(WORKBENCH_CSS, /#agent-panel-view\[data-byok-ready="false"\] > \.ap-conv-bar,/);

  for (const key of [
    "agent.conversations",
    "agent.newConversation",
    "agent.conversationsEmpty",
    "agent.conversationUntitled",
    "agent.conversationDelete",
    "agent.conversationDeleteConfirm",
    "agent.conversationBusy",
    "agent.extractConversationTitle",
    "agent.conversationSearch",
    "agent.conversationSearchEmpty",
  ]) {
    assert.ok(I18N.zh[key] && I18N.en[key], `${key} in both languages`);
  }
});

test("assistant messages keep their flex gap: no inline display on the pi-* light elements", () => {
  const src = readFileSync(new URL("./piWebUiComponents.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /\.style\.display\s*=/, "an inline display would beat .ap-msg and remove the spacing");
  assert.match(WORKBENCH_CSS, /\.ap-msg \{[^}]*display: flex;[^}]*gap: 10px;/);
});

test("composer: no default ask label, and focus opens the box with an animated height", async () => {
  const { I18N } = await import("./browserEntry.ts");
  assert.equal(I18N.zh["agent.hintAsk"], undefined, "the 仅讨论，不写入 label is gone");
  const renderSrc = readFileSync(new URL("./workbench/agent/agentRender.ts", import.meta.url), "utf8");
  assert.doesNotMatch(renderSrc, /agent\.hintAsk/);
  assert.match(WORKBENCH_CSS, /\.ap-intent-hint:not\(:empty\)/, "an empty hint stays hidden");
  assert.match(WORKBENCH_CSS, /#agent-composer-input \{[^}]*max-height: 168px;[^}]*transition: height/);
  const composerSrc = readFileSync(new URL("./workbench/agent/agentComposer.ts", import.meta.url), "utf8");
  assert.doesNotMatch(
    composerSrc,
    /font:\s*cs\.font/,
    "mirror must not copy cs.font shorthand which is empty under tabular-nums in WebKit",
  );
  assert.match(composerSrc, /fontSize:\s*cs\.fontSize/);
  assert.match(composerSrc, /fontFamily:\s*cs\.fontFamily/);
  assert.match(composerSrc, /border:\s*"none"/);
  const wiring = readFileSync(new URL("./workbench/agent/agentInteractions.ts", import.meta.url), "utf8");
  assert.match(wiring, /addEventListener\("focus", \(\) => autosizeAgentComposer\(input, true\)\)/);
  assert.match(wiring, /addEventListener\("blur", \(ev\) => \{[^}]*autosizeAgentComposer\(input, /, "blur re-fits the box");
  assert.match(wiring, /new ResizeObserver\([\s\S]*?composerRo\.observe\(input\)/);
});

test("composer: pressing its buttons keeps the input focused, and a refocused input keeps its popover", () => {
  const wiring = readFileSync(new URL("./workbench/agent/agentInteractions.ts", import.meta.url), "utf8");
  assert.match(
    wiring,
    /querySelector\("\.ap-composer"\)\?\.addEventListener\("mousedown"[\s\S]{0,240}ev\.preventDefault\(\)/,
    "a mousedown on a composer button must not blur the input (the fold would interrupt / and @ popovers)",
  );
  assert.match(
    wiring,
    /if \(document\.activeElement !== input\) closeAgentPopover\(\)/,
    "the delayed blur close must not shut a popover the input reopened",
  );
});

test("switching to the assistant view does not focus the composer", () => {
  const wiring = readFileSync(new URL("./workbench/agent/agentInteractions.ts", import.meta.url), "utf8");
  const tabSwitch = wiring.slice(wiring.indexOf("const handleRightViewBtnActivate"), wiring.indexOf("if (drawerViewSegEl)"));
  assert.ok(tabSwitch.includes("expandRightDrawer"));
  assert.doesNotMatch(tabSwitch, /\.focus\(/);
  const drawer = readFileSync(new URL("./workbench/drawer/rightDrawer.ts", import.meta.url), "utf8");
  assert.doesNotMatch(drawer, /getAgentComposerInput\(\)\?\.focus\(/);
});

test("switching to the assistant view does not rebuild the feed or move its scroll", () => {
  const drawer = readFileSync(new URL("./workbench/drawer/rightDrawer.ts", import.meta.url), "utf8");
  assert.doesNotMatch(drawer, /agentFeedSignature\s*=\s*""/, "a tab switch must not force a feed re-render");
  const render = readFileSync(new URL("./workbench/agent/agentRender.ts", import.meta.url), "utf8");
  const feed = render.slice(render.indexOf("export function renderAgentChatFeed"), render.indexOf("function renderAgentMessageHtml"));
  assert.match(feed, /feedScrollAfterRender\(/);
  assert.doesNotMatch(feed, /\n\s*feedEl\.scrollTop = feedEl\.scrollHeight;/, "never an unconditional jump to the bottom");
});

test("context chips live in the composer box, where @ adds them, with follow-canvas as a composer tool", async () => {
  const box = INDEX_HTML.slice(INDEX_HTML.indexOf('class="ap-composer-box"'), INDEX_HTML.indexOf('id="agent-composer-input"'));
  assert.match(box, /id="agent-context-bar"/, "the chips row is the first row of the composer box");
  const head = INDEX_HTML.slice(INDEX_HTML.indexOf('id="agent-panel-view"'), INDEX_HTML.indexOf('id="agent-chat-feed"'));
  assert.doesNotMatch(head, /id="agent-context-bar"/, "no context bar above the feed any more");
  const tools = INDEX_HTML.slice(INDEX_HTML.indexOf('class="ap-composer-tools"'), INDEX_HTML.indexOf('class="ap-composer-right"'));
  assert.match(tools, /id="agent-mention-btn"[\s\S]*id="agent-follow-canvas-btn"[^>]*aria-pressed=/);
  assert.match(WORKBENCH_CSS, /\.ap-ctx-chip\.pinned \{[^}]*border-color:/, "pinned chips stand out from followed ones");
  assert.match(WORKBENCH_CSS, /\.ap-ctx-chip\.is-new \{[^}]*animation: ap-ctx-enter 0\.15s/);
  assert.match(WORKBENCH_CSS, /prefers-reduced-motion: reduce\) \{\s*#agent-panel-view \.ap-ctx-chip\.is-new \{\s*animation: none;/);
  assert.doesNotMatch(WORKBENCH_CSS, /\.ap-ctx-[a-z-]+[^{]*\{[^}]*border-left:/, "no left-edge highlight on chips");
  const { I18N } = await import("./browserEntry.ts");
  for (const key of ["agent.contextLabel", "agent.ctxMore", "agent.ctxLess", "agent.ctxSent"]) {
    assert.ok(I18N.zh[key] && I18N.en[key], `${key} is translated`);
  }
  const composerSrc = readFileSync(new URL("./workbench/agent/agentComposer.ts", import.meta.url), "utf8");
  assert.match(composerSrc, /role: "user",[\s\S]{0,80}context: computeAgentContextItems\(\)/, "a sent question keeps its context");
});

test("composer: no divider above it, the feed fades out instead; the conversation bar has even padding", () => {
  assert.doesNotMatch(WORKBENCH_CSS, /\.ap-composer \{[^}]*border-top:/, "no hairline over the composer");
  assert.match(WORKBENCH_CSS, /\.ap-composer \{[^}]*padding: 0 22px 16px;/, "the fade sits right on the input box");
  assert.match(
    WORKBENCH_CSS,
    /\.ap-composer::before \{[^}]*bottom: calc\(100% - 1px\);[^}]*height: 25px;[^}]*linear-gradient\(to top, var\(--bg-drawer\) 2px, transparent\);[^}]*pointer-events: none;/,
  );
  assert.doesNotMatch(
    WORKBENCH_CSS,
    /\.ap-composer::before \{[^}]*z-index:/,
    "fade stays at auto z-index so it does not paint over the input box top border",
  );
  assert.match(
    WORKBENCH_CSS,
    /\.ap-composer-box \{[^}]*position:\s*relative;/,
    "input box sits above the composer top fade in paint order",
  );
  assert.doesNotMatch(
    WORKBENCH_CSS,
    /\.ap-composer-box \{[^}]*z-index:/,
    "input box creates no stacking context that traps nested popovers",
  );
  assert.match(WORKBENCH_CSS, /\.ap-conv-bar \{[^}]*padding: 6px 14px 6px 16px;/);
  assert.match(
    WORKBENCH_CSS,
    /\.ap-conv-bar::after \{[^}]*top: calc\(100% - 1px\);[^}]*height: 21px;[^}]*linear-gradient\(to bottom, var\(--bg-drawer\) 2px, transparent\);[^}]*pointer-events: none;/,
    "the feed fades out under the conversation bar as well",
  );
  assert.match(WORKBENCH_CSS, /\.ap-feed \{[^}]*padding: 20px 24px 24px;/, "the feed's top padding clears the fade");
});

test("composer: the first focus animates too (no auto height to transition from); the switcher shows a chats icon", () => {
  const src = readFileSync(new URL("./workbench/agent/agentComposer.ts", import.meta.url), "utf8");
  assert.match(
    src,
    /if \(!input\.style\.height && input\.offsetHeight > 0\) \{\s*input\.style\.height = `\$\{input\.offsetHeight\}px`;\s*void input\.offsetHeight;/,
    "the rendered height is pinned and flushed before the first resize",
  );
  const btn = INDEX_HTML.slice(INDEX_HTML.indexOf('id="agent-conversations-btn"'), INDEX_HTML.indexOf('id="agent-conversation-title"'));
  assert.match(btn, /data-mgc="mgc_chats_line"/);
  assert.doesNotMatch(btn, /mgc_time_line/, "a clock reads as the timeline, not a conversation list");
});

test("the model pill delegates its icon to the provider-logo island with chip fallback, never a robot face", () => {
  const pill = INDEX_HTML.slice(INDEX_HTML.indexOf('id="agent-model-pill"'), INDEX_HTML.indexOf('id="agent-model-pill-label"'));
  assert.match(pill, /id="agent-model-pill-icon"/);
  assert.match(pill, /data-react-island="agent-model-pill-icon"/);
  assert.doesNotMatch(pill, /mgc_bot_line/);
  const menusSrc = readFileSync(new URL("./workbench/ui/AgentMenusIsland.tsx", import.meta.url), "utf8");
  assert.match(menusSrc, /<Icon name="chip"/);
  assert.match(menusSrc, /<ModelProviderLogo/);
});

test("frameLoop.ts reads cached canvas bounds and never calls getBoundingClientRect per frame (T1.6)", () => {
  const frameLoopSrc = readFileSync(
    new URL("./workbench/canvas/frameLoop.ts", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(
    frameLoopSrc,
    /getBoundingClientRect/,
    "frameLoop.ts must not call getBoundingClientRect inside the requestAnimationFrame loop",
  );
  assert.match(frameLoopSrc, /getCachedCanvasBoundingRect/);
  assert.match(frameLoopSrc, /observeCanvasBoundingRect/);
});

test("sdfStudioRenderer.ts has no fixed-length scene uniform arrays ([16] / [96]) or instance count clamps (64 / 256) (T1.7, T1.8)", () => {
  const sdfSrc = readFileSync(new URL("./sdfStudioRenderer.ts", import.meta.url), "utf8");
  assert.doesNotMatch(sdfSrc, /\[\s*16\s*\]/, "no [16] slab uniform arrays in SDF shaders");
  assert.doesNotMatch(sdfSrc, /\[\s*96\s*\]/, "no [96] node uniform arrays in SDF shaders");
  assert.doesNotMatch(sdfSrc, /Math\.min\([^)]*,\s*256\s*\)/, "no 256-sculpture instance cap");
  assert.doesNotMatch(sdfSrc, /Math\.min\([^)]*,\s*64\s*\)/, "no 64-slab instance cap");
  assert.match(sdfSrc, /renderTerritoryFieldPass/);
  assert.match(sdfSrc, /renderAoSplatPass/);
  assert.match(sdfSrc, /v_screenRadius/);
});

test("index.html and canvas-stage.css declare #ks-canvas-overlay with pointer-events: none above #bitemporal-graph-canvas (T2.1)", () => {
  const indexHtml = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const canvasStageCss = readFileSync(
    new URL("./styles/canvas-stage.css", import.meta.url),
    "utf8",
  );
  assert.match(
    indexHtml,
    /<canvas id="bitemporal-graph-canvas"><\/canvas>\s*<canvas id="ks-canvas-overlay" class="ks-canvas-overlay" aria-hidden="true"><\/canvas>/,
  );
  assert.match(canvasStageCss, /#ks-canvas-overlay[\s\S]*?pointer-events:\s*none/);
});

test("edge shaders and edgePass keep particle speed independent of highlight (PIT-26, T2.2)", () => {
  const edgeVertSrc = readFileSync(
    new URL("./workbench/canvas/gl/shaders/edge.vert.glsl.ts", import.meta.url),
    "utf8",
  );
  const edgePassSrc = readFileSync(
    new URL("./workbench/canvas/gl/edgePass.ts", import.meta.url),
    "utf8",
  );
  assert.match(edgeVertSrc, /fract\(u_time \* PARTICLE_SPEED \+ a_spriteParams\.y\)/);
  assert.doesNotMatch(
    edgeVertSrc,
    /u_time\s*\*[^;]*highlight/i,
    "particle phase in vertex shader must not multiply u_time by highlight",
  );
  assert.match(edgePassSrc, /0\.82/);
});

test("resolveCanvasBackgroundDragKind maps left/right/shift+left across 2D, 2.5D tabletop, and 3D volumetric space and updates #canvas-help-popover", () => {
  // 1. 2D planar mode: left-drag, right-drag, and shift+left-drag all pan identically
  assert.equal(resolveCanvasBackgroundDragKind(0, false, "2d", false), "pan");
  assert.equal(resolveCanvasBackgroundDragKind(2, false, "2d", false), "pan");
  assert.equal(resolveCanvasBackgroundDragKind(0, true, "2d", false), "pan");

  // 2. 2.5D tabletop diorama: left-drag pans, right-drag and shift+left-drag orbit
  assert.equal(resolveCanvasBackgroundDragKind(0, false, "3d", false), "pan");
  assert.equal(resolveCanvasBackgroundDragKind(2, false, "3d", false), "orbit");
  assert.equal(resolveCanvasBackgroundDragKind(0, true, "3d", false), "orbit");

  // 3. 3D volumetric space (3D 全维空间): left-drag orbits, right-drag and shift+left-drag pan
  assert.equal(resolveCanvasBackgroundDragKind(0, false, "3d", true), "orbit");
  assert.equal(resolveCanvasBackgroundDragKind(2, false, "3d", true), "pan");
  assert.equal(resolveCanvasBackgroundDragKind(0, true, "3d", true), "pan");

  // 4. Bottom-right help popover (#canvas-help-popover) documents all 3 modes via CanvasHelpPopoverIsland (PIT-02)
  assert.ok(INDEX_HTML.includes('id="canvas-help-popover"'));
  assert.equal(INDEX_HTML.includes('data-i18n="help.space3d"'), false);
  const canvasLegendModelSrc = readFileSync(
    new URL("./workbench/canvas/canvasLegendModel.ts", import.meta.url),
    "utf8",
  );
  for (const key of [
    "help.space3d",
    "help.space3dKey",
    "help.rotate3d",
    "help.rotate3dKey",
    "help.panZoom",
    "help.panZoomKey",
  ]) {
    assert.ok(canvasLegendModelSrc.includes(`"${key}"`), `canvasLegendModel missing ${key}`);
  }
});

test("territory title hover spotlight (Scheme A) isolates all nodes in the hovered territory and overrides prior node selection", async () => {
  const { setHeadlessTestSnapshot } = await import("./browserEntry.ts");
  setHeadlessTestSnapshot({
    scene: {
      nodes: [
        { node_id: "#f-101", case_id: "case-alpha", branch_id: "main", node_type: "fact", status: "active", content: "A1", line_number: 1, layer: 1, x: 0, y: 0, z: 0 },
        { node_id: "#h-102", case_id: "case-alpha", branch_id: "main", node_type: "hypothesis", status: "active", content: "A2", line_number: 2, layer: 2, x: 10, y: 0, z: 0 },
        { node_id: "#g-201", case_id: "case-beta", branch_id: "main", node_type: "fact", status: "active", content: "B1", line_number: 1, layer: 1, x: 100, y: 0, z: 0 },
      ],
      edges: [],
      entity_ribbons: [],
    },
  } as unknown as Parameters<typeof setHeadlessTestSnapshot>[0]);

  assert.equal(resolveActiveTerritorySpotlightId(null, null), null);
  assert.equal(resolveActiveTerritorySpotlightId(null, "case-alpha"), "case-alpha");
  assert.equal(resolveActiveTerritorySpotlightId("case-beta", "case-alpha"), "case-beta");

  // Even when a node in case-beta (#g-201) is selected, hovering case-alpha's title spotlights only case-alpha's nodes
  const alphaSet = computeActiveSpotlightSet("#g-201", "case-alpha");
  assert.ok(alphaSet);
  assert.deepEqual(Array.from(alphaSet).sort(), ["f-101", "h-102"]);

  // Leaving the territory title restores the selected node spotlight (#g-201)
  const fallbackSet = computeActiveSpotlightSet("#g-201", null);
  assert.ok(fallbackSet);
  assert.deepEqual(Array.from(fallbackSet), ["g-201"]);

  // Entity spotlight priority: hovered territory > hovered entity preview > locked entity filter (+ active node selection) > selected node
  setHeadlessTestSnapshot({
    active_project_id: "entity-spotlight-test",
    active_branch_id: "main",
    active_theme_id: "studio",
    active_dimension: "3d",
    active_file_path: "cases/case-alpha.md",
    active_file_content: "",
    highlighted_entity: "Elena",
    projects: [],
    vault_files: [],
    entity_names: ["Elena", "Marcus"],
    overview: {
      total_cases: 2,
      active_nodes: 3,
      stale_nodes: 0,
      falsified_nodes: 0,
      total_edges: 0,
      total_principles: 0,
      branches: ["main"],
      recent_mutations: [],
    },
    scene: {
      nodes: [
        { node_id: "#f-101", case_id: "case-alpha", branch_id: "main", node_type: "fact", status: "active", content: "@Elena found latency", line_number: 1, layer: 1, x: 0, y: 0, z: 0 },
        { node_id: "#h-102", case_id: "case-alpha", branch_id: "main", node_type: "hypothesis", status: "active", content: "@Marcus checked cache", line_number: 2, layer: 2, x: 10, y: 0, z: 0 },
        { node_id: "#g-201", case_id: "case-beta", branch_id: "main", node_type: "fact", status: "active", content: "@Elena confirmed SLA", line_number: 1, layer: 1, x: 100, y: 0, z: 0 },
      ],
      edges: [],
      entity_ribbons: {
        Elena: { entity_name: "Elena", node_ids: ["#f-101", "#g-201"] },
        Marcus: { entity_name: "Marcus", node_ids: ["#h-102"] },
      },
    },
  } as unknown as Parameters<typeof setHeadlessTestSnapshot>[0]);

  // Locked entity filter spotlights matching entity nodes even with no selected node
  const lockedOnly = computeActiveSpotlightSet(null, null, null);
  assert.ok(lockedOnly);
  assert.deepEqual(Array.from(lockedOnly).sort(), ["f-101", "g-201"]);

  // Selecting a node while an entity filter is locked keeps entity nodes AND the clicked node spotlighted
  const lockedPlusSelection = computeActiveSpotlightSet("#h-102", null, null);
  assert.ok(lockedPlusSelection);
  assert.deepEqual(Array.from(lockedPlusSelection).sort(), ["f-101", "g-201", "h-102"]);

  // Hovering a different entity in the sidebar previews ONLY that hovered entity (overrides locked entity & selection)
  const hoverPreview = computeActiveSpotlightSet("#g-201", null, "Marcus");
  assert.ok(hoverPreview);
  assert.deepEqual(Array.from(hoverPreview), ["h-102"]);

  // Hovered territory still wins over hovered entity preview
  const territoryWins = computeActiveSpotlightSet("#g-201", "case-alpha", "Elena");
  assert.ok(territoryWins);
  assert.deepEqual(Array.from(territoryWins).sort(), ["f-101", "h-102"]);
  setHeadlessTestSnapshot(null);
});

test("resolveKeystaveEditorCompletions suggests mode-aware node tags, polarized edge relations, #node-ids, and @entities/@today", () => {
  // 1. Node kind tag completion after `- [` reads active mode's explicit kinds + standard classes
  const adrTags = resolveKeystaveEditorCompletions({
    linePrefix: "- [",
    modeId: "adr_architect",
  });
  assert.ok(adrTags.length >= 8);
  assert.equal(adrTags[0].replaceFromOffset, 2);
  assert.ok(adrTags.some((t) => t.label === "[现象]" && t.detail === "现象" && t.insertText === "[现象] "));

  const filteredTag = resolveKeystaveEditorCompletions({
    linePrefix: "- [dec",
    modeId: "adr_architect",
  });
  assert.equal(filteredTag.length, 1);
  assert.equal(filteredTag[0].label, "[decision]");
  assert.equal(filteredTag[0].detail, "决议");

  // 2. Indented edge relation completion after `  - <-` or `  !`
  const posEdges = resolveKeystaveEditorCompletions({
    linePrefix: "  - <-",
  });
  assert.ok(posEdges.some((e) => e.insertText === "<- causes: #"));
  assert.ok(posEdges.some((e) => e.insertText === "<- depends_on: #"));
  assert.equal(posEdges[0].replaceFromOffset, 4);

  const negEdges = resolveKeystaveEditorCompletions({
    linePrefix: "  ! fal",
  });
  assert.equal(negEdges.length, 1);
  assert.equal(negEdges[0].insertText, "! falsifies: #");

  // 3. Target `#node-id` completion after `#`
  const nodeItems = resolveKeystaveEditorCompletions({
    linePrefix: "  - <- depends_on: #f-",
    nodes: [
      { id: "#f-101", kind: "fact", content: "Redis 集群连接池峰值达到 98%" },
      { id: "#d-202", kind: "decision", content: "扩容代理层并启用读写分离" },
    ],
  });
  assert.equal(nodeItems.length, 1);
  assert.equal(nodeItems[0].label, "#f-101");
  assert.equal(nodeItems[0].insertText, "#f-101");
  assert.ok(nodeItems[0].detail.includes("Redis"));

  // Exact single match closes the completion list automatically
  const exactNodeMatch = resolveKeystaveEditorCompletions({
    linePrefix: "  - <- depends_on: #f-101",
    nodes: [{ id: "#f-101", kind: "fact", content: "Redis 集群连接池峰值达到 98%" }],
  });
  assert.equal(exactNodeMatch.length, 0);

  // 4. `@entity`, `@today`, and indented `@source:` completion
  const atItems = resolveKeystaveEditorCompletions({
    linePrefix: "- [fact] #f-102 @",
    entities: ["网关服务", "DBA团队"],
    today: "2026-11-09",
  });
  assert.equal(atItems[0].label, "@2026-11-09");
  assert.ok(atItems.some((i) => i.label === "@网关服务"));
  assert.ok(atItems.some((i) => i.label === "@DBA团队"));

  const indentedAt = resolveKeystaveEditorCompletions({
    linePrefix: "  - @sou",
    entities: ["网关服务"],
    today: "2026-11-09",
  });
  assert.equal(indentedAt.length, 1);
  assert.equal(indentedAt[0].insertText, "@source: sources/");

  // 5. English completion details when `lang: "en"`
  const enAdrTags = resolveKeystaveEditorCompletions({
    linePrefix: "- [",
    modeId: "adr_architect",
    lang: "en",
  });
  assert.ok(enAdrTags.some((t) => t.label === "[现象]" && t.detail === "Incident"));

  const enEdges = resolveKeystaveEditorCompletions({
    linePrefix: "  - <- cau",
    lang: "en",
  });
  assert.equal(enEdges[0].detail, "Positive: Causes");

  const enAt = resolveKeystaveEditorCompletions({
    linePrefix: "- [fact] #f-102 @",
    entities: ["Gateway"],
    today: "2026-11-09",
    lang: "en",
  });
  assert.equal(enAt[0].detail, "Today (@time)");
  assert.equal(enAt[1].detail, "Entity (@entity)");
});

test("Default 2.5D per-project config persistence, semantic class colors, human-readable labels, and jump return history", async () => {
  const {
    applyPersistedCanvasViewportState,
    saveCanvasViewportStateToStorage,
    restoreOrFitProjectCanvasViewport,
    setHeadlessTestSnapshot,
    normalizeNodeClass,
    resolveNodeClassAccentColor,
    statusAccentColor,
    formatNodeHumanSummary,
    formatNodeHumanBadge,
    formatDocHumanTitle,
    formatNodeStatusHumanLabel,
    formatMutationHumanSummary,
    pushJumpReturnPoint,
    popJumpReturnPoint,
    clearJumpReturnStack,
  } = await import("./index.ts");

  setHeadlessTestSnapshot({
    active_project_id: "proj-alpha",
    projects: [],
    active_dimension: "2.5d",
    active_theme_id: "sky",
    active_branch_id: "main",
    show_what_if_overlay: false,
    scrubber_timestamp: null,
    highlighted_entity: null,
    active_file_path: "cases/01-gateway-outage.md",
    active_file_content: "",
    entity_names: [],
    overview: {
      total_cases: 1,
      active_nodes: 1,
      falsified_nodes: 0,
      stale_nodes: 1,
      total_edges: 0,
      total_principles: 0,
      branches: ["main"],
      recent_mutations: [],
    },
    latest_frame: {
      frame_time_micros: 0,
      node_count: 2,
      edge_count: 0,
      active_visible_nodes_at_scrubber: 2,
      restored_falsified_nodes_at_scrubber: 0,
    },
    vault_files: [
      {
        id: "01-gateway-outage",
        rel_path: "cases/01-gateway-outage.md",
        title: "API 网关连接池耗尽复盘",
        kind: "case",
      },
      {
        id: "core-principles",
        rel_path: "principles/core-principles.md",
        title: "分布式韧性核心准则",
        kind: "principle",
      },
    ],
    scene: {
      nodes: [
        {
          node_id: "#f-101",
          case_id: "01-gateway-outage",
          branch_id: "main",
          track: "main",
          kind: "fact",
          class: "evidence",
          rank: 1,
          content: "上游重试风暴导致连接池在 12 秒内打满",
          status: "active",
          event_time: "2026-11-08",
          recorded_at: "2026-11-08T10:00:00Z",
          invalidated_at: null,
          mesh_shape: "cube",
          line_number: 8,
          pos_2d: { x: -120, y: -40, z: 0 },
          pos_2_5d: { x: -120, y: -40, z: 0 },
          pos_3d: { x: -120, y: -40, z: 0 },
        },
        {
          node_id: "#d-202",
          case_id: "01-gateway-outage",
          branch_id: "main",
          track: "main",
          kind: "decision",
          class: "decision",
          rank: 4,
          content: "接入自适应熔断与指数退避限流策略",
          status: "stale",
          event_time: "2026-11-09",
          recorded_at: "2026-11-09T10:00:00Z",
          invalidated_at: null,
          mesh_shape: "citadel",
          line_number: 18,
          pos_2d: { x: 140, y: 60, z: 0 },
          pos_2_5d: { x: 140, y: 60, z: 0 },
          pos_3d: { x: 140, y: 60, z: 0 },
        },
      ],
      edges: [],
      entity_ribbons: {},
    },
  });

  // 1. Per-project config remembers `themeId`, `canvasScope`, `viewMode`, `viewPreset`, and `layoutAlgo`;
  //    switching to a brand-new unvisited project resets cleanly to the 2.5D defaults (`3d_iso` + `dag_layered` + `project`).
  applyPersistedCanvasViewportState({
    panX: 120,
    panY: -60,
    zoom: 1.15,
    cameraYaw: 0.22,
    cameraPitch: 0.56,
    viewMode: "2d",
    viewPreset: "2d_workflow",
    layoutAlgo: "chronological",
    themeId: "sky",
    canvasScope: "file",
  });
  const savedAlpha = saveCanvasViewportStateToStorage("proj-alpha");
  assert.equal(savedAlpha.viewMode, "2d");
  assert.equal(savedAlpha.layoutAlgo, "chronological");
  assert.equal(savedAlpha.themeId, "sky");
  assert.equal(savedAlpha.canvasScope, "file");

  const freshBeta = restoreOrFitProjectCanvasViewport("proj-brand-new-unvisited", 1280, 800);
  assert.equal(freshBeta.viewMode, "3d");
  assert.equal(freshBeta.viewPreset, "3d_iso");
  assert.equal(freshBeta.layoutAlgo, "dag_layered");
  assert.equal(freshBeta.canvasScope, "project");

  const restoredAlpha = restoreOrFitProjectCanvasViewport("proj-alpha", 1280, 800);
  assert.equal(restoredAlpha.viewMode, "2d");
  assert.equal(restoredAlpha.viewPreset, "2d_workflow");
  assert.equal(restoredAlpha.layoutAlgo, "chronological");
  assert.equal(restoredAlpha.themeId, "sky");
  assert.equal(restoredAlpha.canvasScope, "file");

  // 2. Semantic classes resolve to the 5 hue families + neutral muted color
  assert.equal(normalizeNodeClass("fact"), "evidence");
  assert.equal(normalizeNodeClass("note"), "claim");
  assert.equal(normalizeNodeClass("question"), "question");
  assert.equal(normalizeNodeClass("decision"), "decision");
  assert.equal(normalizeNodeClass("principle"), "principle");

  const familyColors = (["evidence", "claim", "question", "decision", "principle"] as const).map(
    (cls) => resolveNodeClassAccentColor(cls),
  );
  assert.equal(new Set(familyColors).size, 5, "Each of the 5 hue families must have a distinct accent color");
  assert.equal(statusAccentColor("active", "main", "#5AB8F5", "evidence"), familyColors[0]);
  assert.equal(statusAccentColor("active", "main", "#5AB8F5", "principle"), familyColors[4]);
  assert.equal(statusAccentColor("stale", "main", "#5AB8F5", "evidence"), "#F59E0B");
  assert.equal(statusAccentColor("falsified", "main", "#5AB8F5", "decision"), "#F43F5E");

  // 3. Human-readable formatters replace opaque `#id` / English log strings with natural titles & snippets
  assert.equal(formatNodeHumanSummary("#f-101", 10), "上游重试风暴导致连接…");
  assert.equal(formatNodeHumanBadge("#f-101", 10), "「上游重试风暴导致连接…」(#f-101)");
  assert.equal(formatDocHumanTitle("cases/01-gateway-outage.md"), "API 网关连接池耗尽复盘");
  assert.equal(formatNodeStatusHumanLabel("active", "zh"), "有效");
  assert.equal(formatNodeStatusHumanLabel("stale", "zh"), "待复核");
  assert.equal(formatNodeStatusHumanLabel("falsified", "zh"), "已证伪");
  assert.equal(formatNodeStatusHumanLabel("stale", "en"), "STALE");

  const humanMut = formatMutationHumanSummary("Invalidate node #f-101", "zh");
  assert.ok(humanMut.includes("证伪节点"));
  assert.ok(humanMut.includes("「上游重试风暴导致连接池在"));
  assert.ok(humanMut.includes("(#f-101)"));

  // 4. Multi-step jump return stack records and pops navigation history
  clearJumpReturnStack();
  pushJumpReturnPoint("「上游重试风暴」· #f-101");
  pushJumpReturnPoint("「自适应熔断」· #d-202");
  const poppedLast = await popJumpReturnPoint();
  assert.equal(poppedLast?.label, "「自适应熔断」· #d-202");
  const poppedFirst = await popJumpReturnPoint();
  assert.equal(poppedFirst?.label, "「上游重试风暴」· #f-101");
  const poppedEmpty = await popJumpReturnPoint();
  assert.equal(poppedEmpty, null);
});









test("every custom property the stylesheets read without a fallback is defined (DESIGN.md token ladders)", () => {
  // Defined means a `--name:` declaration in the stylesheets, index.html or HUD code (inline styles),
  // or a `setProperty("--name", …)` call. A `var()` of an undefined name drops its whole declaration.
  const sources = [WORKBENCH_CSS, INDEX_HTML];
  const srcRoot = new URL("./", import.meta.url);
  for (const file of readdirSync(srcRoot, { recursive: true }).map(String)) {
    if (/\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file)) {
      sources.push(readFileSync(new URL(file, srcRoot), "utf8"));
    }
  }
  const defined = new Set<string>();
  for (const text of sources) {
    for (const m of text.matchAll(/(?<![\w-])(--[\w-]+)\s*:/g)) defined.add(m[1]);
    for (const m of text.matchAll(/setProperty\(\s*["'`](--[\w-]+)/g)) defined.add(m[1]);
  }
  const read = new Set([...WORKBENCH_CSS.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)].map((m) => m[1]));
  assert.ok(read.size > 20, "the stylesheets were read");
  assert.deepEqual([...read].filter((name) => !defined.has(name)), []);
});

test("3D right-click pan followed by left-click orbit locks pivot with zero frame-1 pan discontinuity across all pitch angles", () => {
  const visCenterX = 780;
  const visCenterY = 384;
  const zoom = 0.85;

  for (const pitch of [-0.4, -0.2, -0.08, 0.0, 0.08, 0.15, 0.24, 0.35, 0.48, 0.72, 0.94]) {
    for (const yaw of [-0.85, -0.28, 0.18, 0.64]) {
      const rig = new KeystaveCameraRig3D({
        yaw,
        pitch,
        lookAtX: 620,
        lookAtY: 320,
        lookAtZ: 90,
        orthoBlend: 0.18,
        allowVolumetricPitch: true,
      });

      for (const [panX, panY] of [
        [-600, -500],
        [-200, 120],
        [300, -350],
        [420, 480],
        [850, 900],
      ] as const) {
        const centerCanvasX = (visCenterX - panX) / zoom;
        const centerCanvasY = (visCenterY - panY) / zoom;

        // 1. `unprojectPointToGround` returns `{ wx, wy, wz }` that round-trips through `projectPoint` with < 1e-9 error
        const gPt = rig.unprojectPointToGround(centerCanvasX, centerCanvasY, 0);
        const gProj = rig.projectPoint(gPt.wx, gPt.wy, gPt.wz);
        assert.ok(
          Math.hypot(gProj.x - centerCanvasX, gProj.y - centerCanvasY) < 1e-9,
          `unprojectPointToGround round-trip error at pitch=${pitch}, yaw=${yaw}, pan=(${panX},${panY})`,
        );

        // 2. `unprojectOrbitPivot` produces a bounded 3D pivot whose screen projection anchors `panX / panY` with 0.00px jump
        const pivot = rig.unprojectOrbitPivot(centerCanvasX, centerCanvasY, 90);
        const pivotProj = rig.projectPoint(pivot.wx, pivot.wy, pivot.wz);
        assert.ok(
          Math.hypot(pivotProj.x - centerCanvasX, pivotProj.y - centerCanvasY) < 1e-9,
          `unprojectOrbitPivot round-trip error at pitch=${pitch}, yaw=${yaw}, pan=(${panX},${panY})`,
        );

        const anchorScreenX = pivotProj.x * zoom + panX;
        const anchorScreenY = pivotProj.y * zoom + panY;
        const nextPanX0 = anchorScreenX - pivotProj.x * zoom;
        const nextPanY0 = anchorScreenY - pivotProj.y * zoom;
        assert.ok(
          Math.hypot(nextPanX0 - panX, nextPanY0 - panY) < 1e-9,
          `Zero-move orbit lock must preserve panX/panY with 0.00px jump`,
        );
      }
    }
  }
});

test("Dense timeline A+C: 3-tier LOD, cursor-anchored wheel zoom & pan, non-overlapping sparse labels, Shift fine scrub, milestone stepping, and adaptive playback", async () => {
  const {
    computeTimelineColumnWidthPx,
    resolveTimelineLodTier,
    stepTimelineWheelViewport,
    resolveTimelineTickIndexFromViewport,
    ensureTimelineIndexVisible,
    computeTimelineVisibleIndexRange,
    computeFineScrubIndex,
    countTimelineMilestones,
    findAdjacentTimelineMilestoneIndex,
    computeTimelinePlaybackStepDelayMs,
    computeTimelineCameraLeadDelaySec,
    computeTimelineChoreographyPaceFactor,
    formatTimelinePlaybackSpeed,
    computeSparseTimelineLabels,
    TIMELINE_PLAYBACK_SPEEDS,
  } = await import("./workbench/dock/timelineModel.ts");
  const bottomDockCss = readFileSync(new URL("./styles/bottom-dock.css", import.meta.url), "utf8");
  const timelineSrc = readFileSync(new URL("./workbench/dock/timeline.ts", import.meta.url), "utf8");
  const timelineControlsSrc = readFileSync(
    new URL("./workbench/dock/timelineControls.ts", import.meta.url),
    "utf8",
  );

  // 0. Zero gradients in bottom-dock.css, uniform 44x44 square transport buttons, #bottom-dock-toggle-btn, and #timeline-more-menu droplist
  assert.doesNotMatch(bottomDockCss, /(?:linear|radial|conic)-gradient\s*\(/i);
  assert.doesNotMatch(bottomDockCss, /border-left\s*:/i);
  assert.ok(!INDEX_HTML.includes('id="timeline-keyframe-btn"'));
  assert.ok(INDEX_HTML.includes('id="bottom-dock-toggle-btn"'));
  assert.ok(INDEX_HTML.includes('id="timeline-more-btn"'));
  assert.equal(INDEX_HTML.includes('id="timeline-more-menu"'), false);
  const timelineOverlaysMarkup = readFileSync(
    new URL("./workbench/ui/TimelineOverlaysIsland.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(timelineOverlaysMarkup.includes('id="timeline-more-menu"'));
  assert.ok(INDEX_HTML.includes('id="timeline-zoom-reset-btn"'));
  assert.ok(INDEX_HTML.includes('id="kinetic-viewport-window"'));

  assert.match(
    bottomDockCss,
    /#bottom-dock-panel-timeline\s+\.tl-transport-btn\s*\{[^}]*width:\s*44px;[^}]*height:\s*44px;/,
    "all timeline transport buttons must share identical 44x44 square dimensions",
  );

  const playBtnMatch = INDEX_HTML.match(
    /<button[^>]*id="timeline-play-btn"[^>]*>([\s\S]*?)<\/button>/,
  );
  assert.ok(playBtnMatch, "expected #timeline-play-btn in index.html");
  assert.doesNotMatch(playBtnMatch[1]!, /<span\b/i, "play button must be icon-only");
  assert.doesNotMatch(
    timelineSrc,
    /playBtn\.innerHTML\s*=\s*`[^`]*<span\b/,
    "updatePlayButtonUi must keep play/pause button icon-only",
  );

  const moreBtnMatch = INDEX_HTML.match(
    /<button([^>]*id="timeline-more-btn"[^>]*)>([\s\S]*?)<\/button>/,
  );
  assert.ok(moreBtnMatch, "expected #timeline-more-btn in index.html");
  assert.match(moreBtnMatch[1]!, /aria-haspopup="menu"/);
  assert.match(moreBtnMatch[1]!, /aria-controls="timeline-more-menu"/);
  assert.doesNotMatch(moreBtnMatch[2]!, /<span\b/i, "more button must be icon-only");
  assert.match(moreBtnMatch[2]!, /tl-more-active-dot/);
  assert.match(timelineOverlaysMarkup, /data-timeline-more-item="keyframes"/);
  assert.match(timelineOverlaysMarkup, /data-timeline-more-item="follow-camera"/);
  assert.match(timelineControlsSrc, /moreBtn\.addEventListener\("click",\s*\(\)\s*=>\s*\{\s*toggleTimelineMoreMenu\(\);/);

  // 1. 3-tier LOD resolves cleanly from live column width (`full` >= 108px, `compact` 42..108px, `spectrum` < 42px)
  assert.equal(resolveTimelineLodTier(computeTimelineColumnWidthPx(5, 720, 1)), "full");
  assert.equal(resolveTimelineLodTier(computeTimelineColumnWidthPx(12, 720, 1)), "compact");
  assert.equal(resolveTimelineLodTier(computeTimelineColumnWidthPx(180, 720, 1)), "spectrum");

  // 2. Cursor-anchored wheel zoom keeps the point under the cursor fixed and transitions spectrum -> compact -> full
  const totalCount = 180;
  const viewportW = 720;
  const anchorRatio = 0.68;
  const initialIdx = resolveTimelineTickIndexFromViewport(anchorRatio, totalCount, 1, 0);
  const initialWorld = anchorRatio;

  let vp = { zoom: 1, panRatio: 0 };
  for (let step = 0; step < 18; step++) {
    vp = stepTimelineWheelViewport(vp, {
      deltaX: 0,
      deltaY: -120,
      anchorViewportRatio: anchorRatio,
      totalCount,
      viewportWidthPx: viewportW,
    });
    const worldUnderAnchor = vp.panRatio + anchorRatio / vp.zoom;
    assert.ok(
      Math.abs(worldUnderAnchor - initialWorld) < 1e-6,
      `cursor world anchor drifted at zoom=${vp.zoom}`,
    );
    assert.equal(
      resolveTimelineTickIndexFromViewport(anchorRatio, totalCount, vp.zoom, vp.panRatio),
      initialIdx,
    );
  }
  assert.equal(
    resolveTimelineLodTier(computeTimelineColumnWidthPx(totalCount, viewportW, vp.zoom)),
    "full",
    "zooming in on 180 days reaches full L0 summary cards",
  );

  // Horizontal pan moves within bounds, and stepping to an offscreen index brings it cleanly into view
  const pannedLeft = stepTimelineWheelViewport(vp, {
    deltaX: -900,
    deltaY: 0,
    anchorViewportRatio: 0.5,
    totalCount,
    viewportWidthPx: viewportW,
  });
  assert.ok(pannedLeft.panRatio < vp.panRatio);
  const followed = ensureTimelineIndexVisible(pannedLeft, totalCount - 1, totalCount, viewportW);
  const visRange = computeTimelineVisibleIndexRange(totalCount, followed.zoom, followed.panRatio);
  assert.equal(visRange.endIdx, totalCount - 1);

  // 3. Sparse date ruler on a 240-day project never overlaps labels and preserves the live endpoint
  const densePoints = Array.from({ length: 240 }, (_, idx) => {
    const month = String(Math.floor(idx / 28) + 1).padStart(2, "0");
    const day = String((idx % 28) + 1).padStart(2, "0");
    return {
      date: `2026-${month}-${day}` as string | null,
      label: `${month}-${day}`,
      summary: `Day ${idx}`,
      factCount: 1,
      noteCount: idx % 3 === 0 ? 2 : 0,
      decisionCount: idx === 45 || idx === 130 ? 1 : 0,
      falsifiedCount: idx === 92 ? 1 : 0,
      nodeIds: [`#f-${idx}`],
    };
  });
  densePoints.push({
    date: null,
    label: "最新",
    summary: "All",
    factCount: 240,
    noteCount: 160,
    decisionCount: 2,
    falsifiedCount: 1,
    nodeIds: ["ALL"],
  });

  const sparse = computeSparseTimelineLabels(densePoints, viewportW, 1, 0, 72);
  assert.ok(sparse.length >= 5 && sparse.length <= 12);
  assert.equal(sparse[sparse.length - 1]?.label, "最新");
  for (let i = 1; i < sparse.length; i++) {
    const prevPx = (sparse[i - 1]!.leftPct / 100) * viewportW;
    const currPx = (sparse[i]!.leftPct / 100) * viewportW;
    assert.ok(
      currPx - prevPx >= 72 * 0.85,
      `sparse labels overlapped: ${prevPx}px vs ${currPx}px`,
    );
  }

  // 4. Precision Shift+drag requires >= 14px per single-day step even when columns are 3px wide
  assert.equal(computeFineScrubIndex(100, 5, 3, densePoints.length), 100);
  assert.equal(computeFineScrubIndex(100, 15, 3, densePoints.length), 101);
  assert.equal(computeFineScrubIndex(100, -28, 3, densePoints.length), 98);

  // 5. Milestone stepping jumps directly across decision (45, 130) and falsification (92) pivots
  assert.equal(countTimelineMilestones(densePoints), 3);
  assert.equal(findAdjacentTimelineMilestoneIndex(densePoints, 0, 1), 45);
  assert.equal(findAdjacentTimelineMilestoneIndex(densePoints, 45, 1), 92);
  assert.equal(findAdjacentTimelineMilestoneIndex(densePoints, 92, 1), 130);
  assert.equal(findAdjacentTimelineMilestoneIndex(densePoints, 130, 1), densePoints.length - 1);
  assert.equal(findAdjacentTimelineMilestoneIndex(densePoints, 130, -1), 92);

  // 6. Playback speeds include 0.25x & 0.5x, and narrative playback prevents strobing on dense timelines while dwelling longer on pivots & camera-follow pans
  assert.deepEqual(TIMELINE_PLAYBACK_SPEEDS, [0.25, 0.5, 1.0, 1.5, 2.0, 4.0]);
  assert.equal(formatTimelinePlaybackSpeed(0.25), "0.25×");
  assert.equal(formatTimelinePlaybackSpeed(0.5), "0.5×");
  assert.equal(formatTimelinePlaybackSpeed(1.0), "1.0×");
  assert.equal(computeTimelineChoreographyPaceFactor(0.25, true), 2.0);
  assert.ok(computeTimelineChoreographyPaceFactor(0.5, true) > 1.35);
  assert.equal(computeTimelineChoreographyPaceFactor(0.25, false), 1.0);

  const quietDelay = computeTimelinePlaybackStepDelayMs(densePoints, 10, 1.0, false, false);
  const quietHalfSpeedDelay = computeTimelinePlaybackStepDelayMs(densePoints, 10, 0.5, false, false);
  const quietQuarterSpeedDelay = computeTimelinePlaybackStepDelayMs(
    densePoints,
    10,
    0.25,
    false,
    false,
  );
  const followDelay = computeTimelinePlaybackStepDelayMs(densePoints, 10, 1.0, false, true, 0.35);
  const pivotDelay = computeTimelinePlaybackStepDelayMs(densePoints, 92, 1.0, false, false);
  const sparseHalfSpeedDelay = computeTimelinePlaybackStepDelayMs(
    densePoints.slice(0, 6),
    1,
    0.5,
    false,
    false,
  );
  assert.ok(quietDelay >= 720, `dense quiet day delay (${quietDelay}ms) avoids sub-second strobing`);
  assert.equal(quietHalfSpeedDelay, quietDelay * 2, "0.5x speed doubles dense step dwell time");
  assert.equal(quietQuarterSpeedDelay, quietDelay * 4, "0.25x speed quadruples dense step dwell time");
  assert.ok(followDelay >= 1550, `follow-camera dense step (${followDelay}ms) leaves full glide + morph room`);
  assert.equal(sparseHalfSpeedDelay, 4400, "0.5x speed doubles sparse 2200ms base dwell to 4400ms");
  assert.ok(pivotDelay > quietDelay, `pivot day (${pivotDelay}ms) dwells longer than quiet day (${quietDelay}ms)`);

  // 7. Camera-lead timing (`computeTimelineCameraLeadDelaySec`) returns 0 when already framed, scales with travel & paceFactor, and caps on scrub / fast playback
  assert.equal(
    computeTimelineCameraLeadDelaySec({
      panX: 100,
      panY: 80,
      targetPanX: 104,
      targetPanY: 82,
      zoom: 0.9,
      targetZoom: 0.9,
    }),
    0,
    "tiny camera adjustments (< 10px) add zero artificial hold",
  );
  const shortLead = computeTimelineCameraLeadDelaySec({
    panX: 0,
    panY: 0,
    targetPanX: 90,
    targetPanY: 0,
    zoom: 0.9,
    targetZoom: 0.9,
  });
  const longLead = computeTimelineCameraLeadDelaySec({
    panX: 0,
    panY: 0,
    targetPanX: 460,
    targetPanY: 120,
    zoom: 0.9,
    targetZoom: 0.72,
  });
  const slowMoLead = computeTimelineCameraLeadDelaySec({
    panX: 0,
    panY: 0,
    targetPanX: 460,
    targetPanY: 120,
    zoom: 0.9,
    targetZoom: 0.72,
    paceFactor: 2.0,
  });
  const scrubLead = computeTimelineCameraLeadDelaySec({
    panX: 0,
    panY: 0,
    targetPanX: 460,
    targetPanY: 120,
    zoom: 0.9,
    targetZoom: 0.72,
    continuousScrub: true,
  });
  const fastPlayLead = computeTimelineCameraLeadDelaySec({
    panX: 0,
    panY: 0,
    targetPanX: 460,
    targetPanY: 120,
    zoom: 0.9,
    targetZoom: 0.72,
    playbackStepDelayMs: 250,
  });
  assert.ok(shortLead >= 0.24 && shortLead < longLead, "longer camera travel gets longer lead hold");
  assert.ok(longLead <= 0.42, "1x camera lead hold caps at 420ms");
  assert.ok(slowMoLead > longLead && slowMoLead <= 0.84, "slow-motion paceFactor expands camera lead hold");
  assert.equal(scrubLead, 0.07, "continuous scrubbing caps lead hold at 70ms");
  assert.ok(fastPlayLead <= 0.09, "fast playback caps lead hold to <= 36% of step dwell");
});

test("custom drag gestures suppress native DOM text selection and clean up on blur (PIT-46)", () => {
  const timelineControlsSrc = readFileSync(
    new URL("./workbench/dock/timelineControls.ts", import.meta.url),
    "utf8",
  );
  const pointerDragSrc = readFileSync(
    new URL("./workbench/canvas/interaction/pointerDrag.ts", import.meta.url),
    "utf8",
  );
  const leftSidebarSrc = readFileSync(
    new URL("./workbench/sidebar/leftSidebar.ts", import.meta.url),
    "utf8",
  );
  const docDrawerSrc = readFileSync(
    new URL("./workbench/editor/documentDrawer.ts", import.meta.url),
    "utf8",
  );
  const globalInputSrc = readFileSync(
    new URL("./workbench/globalInput.ts", import.meta.url),
    "utf8",
  );
  const bottomDockCss = readFileSync(new URL("./styles/bottom-dock.css", import.meta.url), "utf8");
  const drawerEditorCss = readFileSync(new URL("./styles/drawer-editor.css", import.meta.url), "utf8");
  const settingsCss = readFileSync(new URL("./styles/settings.css", import.meta.url), "utf8");

  // 1. Timeline left-drag / Shift+drag calls preventDefault(), locks body.ks-timeline-dragging, and cleans up on blur
  assert.match(
    timelineControlsSrc,
    /if\s*\(ev\.button\s*!==\s*0\)\s*return;[\s\S]{0,360}?ev\.preventDefault\(\);[\s\S]{0,360}?ks-timeline-dragging/,
  );
  assert.match(timelineControlsSrc, /window\.addEventListener\("blur",\s*endTimelineTrackGesture\)/);

  // 2. Canvas mousedown suppresses browser selection extension while blurring any prior activeElement
  assert.match(
    pointerDragSrc,
    /canvas\.addEventListener\("mousedown",\s*\(e\)\s*=>\s*\{[\s\S]{0,320}?e\.preventDefault\(\);[\s\S]{0,260}?activeEl\.blur\?\.\(\)/,
  );

  // 3. Both resize grips release their col-resize locks on window blur
  assert.match(leftSidebarSrc, /window\.addEventListener\("blur",\s*\(\)\s*=>\s*\{[\s\S]{0,180}?ks-drawer-resizing/);
  assert.match(docDrawerSrc, /window\.addEventListener\("blur",\s*\(\)\s*=>\s*\{[\s\S]{0,240}?ks-drawer-resizing/);

  // 4. Document-level dragstart prevents accidental HTML5 ghost drags outside editable surfaces
  assert.match(globalInputSrc, /document\.addEventListener\("dragstart"/);

  // 5. CSS locks active drags, range slider labels and drawer chrome while keeping prose/titles selectable
  assert.match(bottomDockCss, /body\.ks-timeline-dragging,\s*body\.ks-timeline-dragging \*\s*\{[^}]*user-select:\s*none !important;/);
  assert.match(drawerEditorCss, /^\s*\.drawer-head\s*\{[^}]*user-select:\s*none;/m);
  assert.match(drawerEditorCss, /^\s*\.cm-gutters\s*\{[^}]*user-select:\s*none;/m);
  assert.match(drawerEditorCss, /^\s*\.obs-doc-title\s*\{[^}]*user-select:\s*text;/m);
  assert.match(settingsCss, /\.ks-theme-field-number,[\s\S]{0,80}?\.ks-theme-param-row\s*\{[^}]*user-select:\s*none;/);
});

test("long-distance camera focus glides smoothly without frame-0 snap and filters bi-temporal backfilled targets (PIT-36)", async () => {
  const { setHeadlessTestSnapshot } = await import("./workbench/canvas/headlessSnapshot.ts");
  const { centerCameraOnNode, focusTimelineSliceOnCanvas } = await import(
    "./workbench/canvas/cameraFocus.ts"
  );
  const { buildTimelinePoints, triggerSmoothTemporalSliceTransition } = await import(
    "./workbench/dock/timeline.ts"
  );
  const { computeTimelineCameraLeadDelaySec } = await import("./workbench/dock/timelineModel.ts");
  const { wb } = await import("./workbench/core/state.ts");

  const vaultFiles = Array.from({ length: 6 }, (_, idx) => ({
    rel_path: `cases/c-${idx}.md`,
    id: `c-${idx}`,
    title: `Case ${idx}`,
    kind: "case" as const,
  }));
  const nodes = [
    {
      node_id: "#n-origin",
      branch_id: "main",
      case_id: "c-0",
      track: "core",
      line_number: 5,
      node_type: "fact",
      cognitive_layer: 1,
      status: "active",
      event_time: "2026-06-01",
      recorded_at: "2026-06-01",
      invalidated_at: null,
      entities: [],
      sources: [],
      content: "Origin fact",
      is_reached_at_scrubber: true,
      is_restored_from_falsified: false,
      x: 0,
      y: 0,
    },
    ...Array.from({ length: 4 }, (_, idx) => ({
      node_id: `#n-mid-${idx + 1}`,
      branch_id: "main",
      case_id: `c-${idx + 1}`,
      track: "core",
      line_number: 5,
      node_type: "fact",
      cognitive_layer: 1,
      status: "active",
      event_time: "2026-06-01",
      recorded_at: "2026-06-01",
      invalidated_at: null,
      entities: [],
      sources: [],
      content: `Mid fact ${idx + 1}`,
      is_reached_at_scrubber: true,
      is_restored_from_falsified: false,
      x: (idx + 1) * 400,
      y: 0,
    })),
    {
      node_id: "#n-backfilled",
      branch_id: "main",
      case_id: "c-5",
      track: "core",
      line_number: 8,
      node_type: "outcome",
      cognitive_layer: 5,
      status: "active",
      // Event occurred 2026-06-05, but recorded later on 2026-06-20 (hidden on 2026-06-05 per PIT-36)
      event_time: "2026-06-05",
      recorded_at: "2026-06-20",
      invalidated_at: null,
      entities: [],
      sources: [],
      content: "Backfilled distant outcome",
      is_reached_at_scrubber: false,
      is_restored_from_falsified: false,
      x: 2800,
      y: 900,
    },
    {
      node_id: "#n-distant",
      branch_id: "main",
      case_id: "c-5",
      track: "core",
      line_number: 12,
      node_type: "decision",
      cognitive_layer: 4,
      status: "active",
      event_time: "2026-06-10",
      recorded_at: "2026-06-10",
      invalidated_at: null,
      entities: [],
      sources: [],
      content: "Distant decision on time",
      is_reached_at_scrubber: true,
      is_restored_from_falsified: false,
      x: 3200,
      y: 960,
    },
  ];

  try {
    setHeadlessTestSnapshot(
      {
        active_project_id: "proj-glide-check",
        projects: [],
        active_dimension: "2d",
        active_theme_id: "obsidian-studio",
        active_branch_id: "main",
        show_what_if_overlay: false,
        scrubber_timestamp: null,
        highlighted_entity: null,
        active_file_path: "cases/c-0.md",
        active_file_content: "",
        entity_names: [],
        overview: {
          total_cases: 6,
          active_nodes: nodes.length,
          falsified_nodes: 0,
          stale_nodes: 0,
          total_edges: 0,
          total_principles: 0,
          branches: ["main"],
          recent_mutations: [],
        },
        latest_frame: {
          frame_time_micros: 0,
          node_count: nodes.length,
          edge_count: 0,
          active_visible_nodes_at_scrubber: nodes.length - 1,
          restored_falsified_nodes_at_scrubber: 0,
        },
        vault_files: vaultFiles,
        scene: { nodes, edges: [] },
      } as never,
      { viewMode: "2d", canvasScopeMode: "project" },
    );
    wb.activeLayoutAlgo = "chronological";
    const timelinePts = buildTimelinePoints(wb.SNAP!.scene.nodes, {
      liveTick: "LIVE",
      liveSummary: "Live",
    });
    const ptBackfilled = timelinePts.find((p) => p.date === "2026-06-05");
    const ptDistant = timelinePts.find((p) => p.date === "2026-06-10");
    assert.ok(ptBackfilled && ptDistant);

    // Frame `#n-origin` first and settle the camera there
    centerCameraOnNode("#n-origin", {
      overrideViewportW: 1280,
      overrideViewportH: 800,
      bottomDockOpen: false,
      overrideStageWidth: 1280,
      leftSidebarOpen: false,
    });
    wb.panX = wb.targetPanX;
    wb.panY = wb.targetPanY;
    wb.zoom = wb.targetZoom;
    wb.panVelX = 0;
    wb.panVelY = 0;
    wb.logZoomVelocity = 0;
    const originPanX = wb.panX;
    const originPanY = wb.panY;

    // 1. Stepping to 2026-06-05 (`#n-backfilled` has event_time=06-05 but recorded_at=06-20):
    // must NOT pull camera to invisible `c-5` while `#n-origin` is already visible in view!
    const backfilledFocus = focusTimelineSliceOnCanvas(ptBackfilled, {
      prevDate: "2026-06-01",
      overrideViewportW: 1280,
      overrideViewportH: 800,
      bottomDockOpen: false,
      overrideStageWidth: 1280,
      leftSidebarOpen: false,
      paceFactor: 2.0,
    });
    assert.equal(
      backfilledFocus,
      null,
      "backfilled node (recorded_at > targetDate) must skip camera retarget when known nodes are already in view",
    );
    assert.equal(wb.targetPanX, originPanX);
    assert.equal(wb.targetPanY, originPanY);

    // 2. Stepping to 2026-06-10 (`#n-distant` in `c-5`, far across the canvas):
    // must NOT snap `wb.panX` / `wb.panY` on frame 0 and must schedule a full distance-scaled glide!
    wb.panX = originPanX + 2600;
    wb.panY = originPanY + 1400;
    wb.targetPanX = wb.panX;
    wb.targetPanY = wb.panY;
    const startPanX = wb.panX;
    const startPanY = wb.panY;
    const startZoom = wb.zoom;

    const distantFocus = focusTimelineSliceOnCanvas(ptDistant, {
      prevDate: "2026-06-01",
      overrideViewportW: 1280,
      overrideViewportH: 800,
      bottomDockOpen: false,
      overrideStageWidth: 1280,
      leftSidebarOpen: false,
      paceFactor: 2.0,
    });
    assert.ok(distantFocus !== null);
    assert.equal(wb.panX, startPanX, "long-distance camera glide must never teleport panX on frame 0");
    assert.equal(wb.panY, startPanY, "long-distance camera glide must never teleport panY on frame 0");
    const travelDist = Math.hypot(wb.targetPanX - wb.panX, wb.targetPanY - wb.panY);
    assert.ok(travelDist > 1800, `expected full cross-canvas travel > 1800px, got ${travelDist}`);
    assert.ok(
      wb.cameraTimelineLeadSec > 1.2,
      `expected cameraTimelineLeadSec (${wb.cameraTimelineLeadSec}) to cover full spring settle`,
    );

    const distantLead = computeTimelineCameraLeadDelaySec({
      panX: startPanX,
      panY: startPanY,
      targetPanX: wb.targetPanX,
      targetPanY: wb.targetPanY,
      zoom: startZoom,
      targetZoom: wb.targetZoom,
      paceFactor: 2.0,
    });
    assert.ok(distantLead > 0.5, `expected substantial camera lead delay, got ${distantLead}`);

    // 3. Temporal transition caps appearHold (<= 0.36s) so `#n-distant` materializes before camera arrives
    triggerSmoothTemporalSliceTransition(ptDistant, {
      prevDate: "2026-06-01",
      leadDelaySec: distantLead,
      morphRate: 3.1,
    });
    const distantHold = wb.nodeTemporalStateMap.get("n-distant::main")?.holdSec ?? 0;
    assert.ok(
      distantHold > 0 && distantHold <= 0.36,
      `appearHold (${distantHold}s) must be capped so target node is visible on arrival`,
    );
  } finally {
    wb.cameraTimelineLeadSec = 0;
    wb.cameraTimelineOmegaScale = 1;
    wb.nodeTemporalStateMap.clear();
    setHeadlessTestSnapshot(null);
  }
});

test("2D rest cards omit port dots and avoid nested double borders across GL and Canvas 2D passes", async () => {
  const { enqueueRestNodeCardGl2D, sharedCanvasCardPass2D } = await import(
    "./workbench/canvas/gl/cardPass.ts"
  );
  const inkTokens = {
    "ink.primary": "#F4F4F5",
    "ink.body": "#D4D4D8",
    "ink.muted": "#71717A",
  };

  const queuedBoxes: Array<Parameters<typeof sharedCanvasCardPass2D.enqueueBox>[0]> = [];
  const queuedCircles: Array<Parameters<typeof sharedCanvasCardPass2D.enqueueCircle>[0]> = [];
  const origBox = sharedCanvasCardPass2D.enqueueBox.bind(sharedCanvasCardPass2D);
  const origCircle = sharedCanvasCardPass2D.enqueueCircle.bind(sharedCanvasCardPass2D);
  sharedCanvasCardPass2D.enqueueBox = (b) => {
    queuedBoxes.push(b);
  };
  sharedCanvasCardPass2D.enqueueCircle = (c) => {
    queuedCircles.push(c);
  };

  const mockMeasureCtx = {
    font: "",
    measureText: (txt: string) => ({ width: txt.length * 6 }),
  } as unknown as CanvasRenderingContext2D;
  const mockGl = {
    TEXTURE_2D: 0x0de1,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    LINEAR: 0x2601,
    CLAMP_TO_EDGE: 0x812f,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    UNPACK_ALIGNMENT: 0x0cf5,
    createTexture: () => ({}),
    bindTexture: () => {},
    texImage2D: () => {},
    texSubImage2D: () => {},
    texParameteri: () => {},
    pixelStorei: () => {},
    deleteTexture: () => {},
  } as unknown as WebGL2RenderingContext;

  try {
    enqueueRestNodeCardGl2D(
      mockGl,
      mockMeasureCtx,
      {
        cleanId: "f-201",
        node: { branch_id: "main", content: "Critical risk node", line_number: 14 },
        effectiveStatus: "stale",
        meta: {
          resolvedTypeZh: "事实",
          resolvedTypeEn: "FACT",
          dateLabel: "06-12",
          linkedSourceCount: 1,
        },
        nodeWeight: 0.7,
        hoverLift: 0,
        emphMix: 0,
        restCardW: 226,
        restCardH: 76,
        worldBoxX: 100,
        worldBoxY: 200,
        baseAlpha: 1,
        isOtherDoc: false,
        isEmphasized: false,
        accent: "#F59E0B",
        cardFillHex: "#141419",
        headerFillHex: "#1C1C24",
        cornerRadius: 7,
        borderAlpha: 0.14,
        ink: inkTokens,
        pivotBranches: [],
        decorators: [
          {
            badgeText: "RISK 78",
            colorHex: "#EF4444",
            ringPulse: true,
            ring: { colorHex: "#EF4444", width: 1.5, dashed: false },
          },
        ],
        previewW: 204,
        allowBadgeHits: false,
        whatIfHits: [],
        lodAlphas: { tier: "full", reducedAlpha: 1, fullAlpha: 1 },
      },
      1,
    );

    // 1. Only the single category status dot is drawn — no left/right port circles
    assert.equal(queuedCircles.length, 1, "2D card must draw only the header status dot, no left/right ports");
    assert.ok(Math.abs(queuedCircles[0]!.cx - 111.5) < 0.01);

    // 2. No concentric outer decorator ring (`wx < 100`) and no 1px-inset rounded header (`wx === 101`)
    assert.equal(
      queuedBoxes.some((b) => b.wx < 100),
      false,
      "plugin ring must fold into the card border instead of drawing an outer double ring",
    );
    assert.equal(
      queuedBoxes.some((b) => b.wx === 101 && b.wy === 201),
      false,
      "header band must sit flush at card top without a 1px inset inner rounded box",
    );
    const headerBox = queuedBoxes.find((b) => b.wx === 100 && b.wy === 200 && b.wh === 22);
    assert.ok(headerBox?.topCornersOnly, "header band rounds only top corners so bottom edge is flat");

    // 3. Exactly one bordered box across the entire card (inner decorator & SRC pills are borderless)
    const borderedBoxes = queuedBoxes.filter((b) => (b.borderWidth ?? 0) > 0 && Boolean(b.borderColor));
    assert.equal(
      borderedBoxes.length,
      1,
      `expected exactly 1 perimeter border box on 2D card, got ${borderedBoxes.length}`,
    );
    assert.equal(borderedBoxes[0]!.wx, 100);
    assert.equal(borderedBoxes[0]!.ww, 226);

    // 4. Counterfactual what-if card also draws only 1 dashed perimeter border (no duplicate solid rim)
    queuedBoxes.length = 0;
    queuedCircles.length = 0;
    enqueueRestNodeCardGl2D(
      mockGl,
      mockMeasureCtx,
      {
        cleanId: "h-301",
        node: { branch_id: "what-if/alt-plan", content: "Sandbox hypothesis", line_number: 22 },
        effectiveStatus: "active",
        meta: {
          resolvedTypeZh: "假设",
          resolvedTypeEn: "HYPOTHESIS",
          dateLabel: "06-14",
          linkedSourceCount: 0,
        },
        nodeWeight: 0.4,
        hoverLift: 0,
        emphMix: 0,
        restCardW: 226,
        restCardH: 76,
        worldBoxX: 400,
        worldBoxY: 200,
        baseAlpha: 1,
        isOtherDoc: false,
        isEmphasized: false,
        accent: "#38BDF8",
        cardFillHex: "#141419",
        headerFillHex: "#1C1C24",
        cornerRadius: 7,
        borderAlpha: 0.14,
        ink: inkTokens,
        pivotBranches: [],
        decorators: [],
        previewW: 204,
        allowBadgeHits: false,
        whatIfHits: [],
        lodAlphas: { tier: "full", reducedAlpha: 1, fullAlpha: 1 },
      },
      1,
    );
    const whatIfBordered = queuedBoxes.filter((b) => (b.borderWidth ?? 0) > 0 && Boolean(b.borderColor));
    assert.equal(whatIfBordered.length, 1, "what-if 2D card must have a single dashed perimeter border");
    assert.ok((whatIfBordered[0]!.dashOn ?? 0) > 0);
  } finally {
    sharedCanvasCardPass2D.enqueueBox = origBox;
    sharedCanvasCardPass2D.enqueueCircle = origCircle;
    sharedCanvasCardPass2D.clearQueue();
  }
});

test("left ribbon tab titles carry bare translated labels without parenthetical hints, and mutation history formats local date-time", async () => {
  const ribbonMatch = INDEX_HTML.match(/<nav class="ks-ribbon" id="ks-ribbon"[^>]*>([\s\S]*?)<\/nav>/);
  assert.ok(ribbonMatch, "#ks-ribbon exists in index.html");
  const ribbonHtml = ribbonMatch[1]!;

  const expectedRibbonButtons: Array<[string, string, string]> = [
    ["ribbon-docs-btn", "sidebar.docs", "项目文档"],
    ["ribbon-entities-btn", "sidebar.entities", "关联对象"],
    ["ribbon-mutations-btn", "sidebar.mutations", "变更历史"],
    ["ribbon-settings-btn", "sidebar.settings", "偏好设置"],
  ];
  for (const [id, i18nKey, zhTitle] of expectedRibbonButtons) {
    const tagMatch = ribbonHtml.match(new RegExp(`<div[^>]*id="${id}"[^>]*>`));
    assert.ok(tagMatch, `expected #${id} in #ks-ribbon`);
    const tag = tagMatch[0]!;
    assert.match(tag, new RegExp(`data-i18n-title="${i18nKey}"`));
    const titleMatch = tag.match(/\stitle="([^"]*)"/);
    assert.ok(titleMatch, `expected title attribute on #${id}`);
    assert.equal(titleMatch[1], zhTitle);
    assert.ok(!/[()（）]/.test(titleMatch[1]!), `#${id} title must not contain parenthetical hints`);
    assert.ok(!/[()（）]/.test(I18N.zh[i18nKey]!), `${i18nKey} zh must not contain parenthetical hints`);
    assert.ok(!/[()（）]/.test(I18N.en[i18nKey]!), `${i18nKey} en must not contain parenthetical hints`);
  }

  const { formatMutationDateTime } = await import("./lib/localDate.ts");
  const previousTz = process.env.TZ;
  try {
    process.env.TZ = "Asia/Shanghai"; // UTC+8
    assert.equal(
      formatMutationDateTime("2026-11-12 16:05:09"),
      "2026-11-13 00:05:09",
      "SQLite CURRENT_TIMESTAMP UTC converts to local YYYY-MM-DD HH:MM:SS",
    );
    assert.equal(
      formatMutationDateTime("2026-10-15T09:00:00Z"),
      "2026-10-15 17:00:00",
      "ISO-8601 Z timestamp converts to local YYYY-MM-DD HH:MM:SS",
    );

    process.env.TZ = "America/Los_Angeles"; // UTC-8 in November
    assert.equal(
      formatMutationDateTime("2026-11-13 07:21:32"),
      "2026-11-12 23:21:32",
      "SQLite UTC timestamp converts accurately in negative UTC offsets",
    );
    assert.equal(
      formatMutationDateTime("2026-06-19"),
      "2026-06-19",
      "bare YYYY-MM-DD stays unshifted (PIT-35)",
    );
    assert.equal(formatMutationDateTime(""), "");
  } finally {
    if (previousTz === undefined) delete process.env.TZ;
    else process.env.TZ = previousTz;
  }

  const mutationsIslandSrc = readFileSync(
    new URL("./workbench/ui/SidebarMutationsIsland.tsx", import.meta.url),
    "utf8",
  );
  assert.match(mutationsIslandSrc, /formatMutationDateTime\(m\.created_at\)/);
  assert.match(mutationsIslandSrc, /className="mut-time"/);
  assert.match(mutationsIslandSrc, /classifyMutationOperation\(m,\s*lang\)/);
  assert.match(mutationsIslandSrc, /className="mut-op-icon"/);
});

test("classifyMutationOperation identifies every mutation kind and formatMutationHumanSummary localizes host summaries", async () => {
  const { classifyMutationOperation, formatMutationHumanSummary } = await import("./index.ts");

  const cases: Array<{
    input: { mutation_id: string; source_channel: string; summary: string };
    expectedKind: string;
    expectedMgc: string;
  }> = [
    {
      input: { mutation_id: "mut-1", source_channel: "mcp", summary: "Upserted 2 node(s) into 2025-w" },
      expectedKind: "upsert",
      expectedMgc: "mgc_add_line",
    },
    {
      input: { mutation_id: "mut-001", source_channel: "mcp-cc", summary: "+2 nodes (cc)" },
      expectedKind: "upsert",
      expectedMgc: "mgc_add_line",
    },
    {
      input: { mutation_id: "mut-2", source_channel: "gui-cmd-k", summary: "记录一次阶段性复盘" },
      expectedKind: "upsert",
      expectedMgc: "mgc_add_line",
    },
    {
      input: { mutation_id: "mut-edit-c1-120", source_channel: "editor-cm6", summary: "Edited principles/core-principles.md" },
      expectedKind: "edit",
      expectedMgc: "mgc_edit_4_line",
    },
    {
      input: { mutation_id: "mut-agent-abc123", source_channel: "agent", summary: "Assistant edited cases/2025-w.md" },
      expectedKind: "edit",
      expectedMgc: "mgc_edit_4_line",
    },
    {
      input: { mutation_id: "mut-3", source_channel: "mcp", summary: "Invalidated #f-101 (@2026-11-12) with 2 stale downstream node(s)" },
      expectedKind: "invalidate",
      expectedMgc: "mgc_alert_octagon_line",
    },
    {
      input: { mutation_id: "mut-4", source_channel: "hud-inspect", summary: "Re-validated #d-102 (@2026-11-12) as still active" },
      expectedKind: "revalidate",
      expectedMgc: "mgc_check_line",
    },
    {
      input: { mutation_id: "mut-prin-001", source_channel: "agent-assistant", summary: "Distilled principle #prin-001 (Safety)" },
      expectedKind: "distill",
      expectedMgc: "mgc_balance_line",
    },
    {
      input: { mutation_id: "mut-5", source_channel: "source-distiller", summary: "Upserted 1 node(s) into 2025-w" },
      expectedKind: "extract",
      expectedMgc: "mgc_workflow_line",
    },
    {
      input: { mutation_id: "mut-6", source_channel: "what-if:promote", summary: "promote what-if/escrow (强制托管) -> 2025-w.md" },
      expectedKind: "promote",
      expectedMgc: "mgc_git_branch_line",
    },
    {
      input: { mutation_id: "mut-7", source_channel: "what-if:discard", summary: "discard what-if/escrow (强制托管)" },
      expectedKind: "discard",
      expectedMgc: "mgc_close_line",
    },
  ];

  for (const tc of cases) {
    const metaZh = classifyMutationOperation(tc.input, "zh");
    const metaEn = classifyMutationOperation(tc.input, "en");
    assert.equal(metaZh.kind, tc.expectedKind, tc.input.summary);
    assert.equal(metaEn.kind, tc.expectedKind, tc.input.summary);
    assert.ok(metaZh.icon.includes(`data-mgc="${tc.expectedMgc}"`), `${tc.expectedKind} icon matches ${tc.expectedMgc}`);
    assert.notEqual(metaZh.label, metaEn.label);
  }

  assert.equal(
    formatMutationHumanSummary("Upserted 2 node(s) into 2025-w", "zh"),
    "写入 2 个节点至 2025-w",
  );
  assert.equal(
    formatMutationHumanSummary("Invalidated #missing-1 (@2026-11-12) with 2 stale downstream node(s)", "zh"),
    "证伪节点 #missing-1（@2026-11-12，波及 2 个下游）",
  );
  assert.equal(
    formatMutationHumanSummary("Invalidated #missing-1 (@2026-11-12) with 0 stale downstream node(s)", "zh"),
    "证伪节点 #missing-1（@2026-11-12）",
  );
  assert.equal(
    formatMutationHumanSummary("Re-validated #missing-2 (@2026-11-12) as still active", "zh"),
    "复核确认 #missing-2（@2026-11-12 仍有效）",
  );
  assert.equal(
    formatMutationHumanSummary("Assistant edited cases/2025-w.md", "zh"),
    "AI 编辑文档 cases/2025-w.md",
  );
  assert.equal(
    formatMutationHumanSummary("Edited cases/2025-w.md", "zh"),
    "编辑文档 cases/2025-w.md",
  );
  assert.equal(
    formatMutationHumanSummary("Edited cases/2025-w.md", "en"),
    "Edited cases/2025-w.md",
  );
});

test("sidebar explorer renders compact single-row file items and non-wrapping tooltip chips", async () => {
  const { buildSidebarExplorerRows } = await import("./browserEntry.ts");
  const { wb } = await import("./workbench/core/state.ts");
  const prevSnap = wb.SNAP;
  const prevFilter = wb.activeSidebarFolderFilter;
  const prevCollapsed = wb.collapsedSidebarFolders;
  const prevExpandedSubdirs = wb.expandedSourceSubdirs;
  try {
    wb.activeSidebarFolderFilter = "all";
    wb.collapsedSidebarFolders = new Set();
    wb.expandedSourceSubdirs = new Set(["interviews"]);
    wb.SNAP = {
      has_active_project: true,
      active_project_id: "demo",
      active_file_path: "sources/interviews/cto-sync.md",
      vault_files: [
        {
          id: "01-kickoff",
          rel_path: "cases/01-kickoff.md",
          title: "Payment Latency Root Cause Investigation",
          kind: "case",
        },
        {
          id: "cto-sync",
          rel_path: "sources/interviews/cto-sync.md",
          title: "Long Human Title That Lives In Hover Tooltip",
          kind: "source",
        },
      ],
      source_dirs: ["sources/interviews"],
      scene: { nodes: [], edges: [] },
      overview: { recent_mutations: [] },
    } as unknown as typeof wb.SNAP;

    const rows = buildSidebarExplorerRows();
    const fileRows = rows.filter((r) => r.kind === "file");
    const caseRow = fileRows.find((r) => r.entry.rel_path === "cases/01-kickoff.md");
    const sourceRow = fileRows.find((r) => r.entry.rel_path === "sources/interviews/cto-sync.md");
    assert.equal(caseRow?.fileNameLabel, "01-kickoff.md");
    assert.equal(sourceRow?.fileNameLabel, "cto-sync.md");
    assert.equal(
      sourceRow?.iconName,
      "fileText",
      "source documents use the regular document icon instead of the quill pen icon",
    );
    assert.equal(sourceRow?.docTitle, "Long Human Title That Lives In Hover Tooltip");
    assert.ok(Array.isArray(sourceRow?.tipChips));
    const sidebarDocsSource = readFileSync(
      new URL("./workbench/ui/SidebarDocsIsland.tsx", import.meta.url),
      "utf8",
    );
    assert.ok(!sidebarDocsSource.includes("tree-path"), "compact .tree-item omits secondary path line");
    assert.ok(!sidebarDocsSource.includes("tree-meta"), "compact .tree-item renders single-row flex children");
  } finally {
    wb.SNAP = prevSnap;
    wb.activeSidebarFolderFilter = prevFilter;
    wb.collapsedSidebarFolders = prevCollapsed;
    wb.expandedSourceSubdirs = prevExpandedSubdirs;
  }

  const sidebarCss = readFileSync(new URL("./styles/sidebar.css", import.meta.url), "utf8");
  for (const selector of [".ks-tip-kind", ".ks-tip-chip", ".tree-node-count"]) {
    const blockMatch = sidebarCss.match(
      new RegExp(`${selector.replace(".", "\\.")}\\s*\\{[^}]*\\}`),
    );
    assert.ok(blockMatch, `${selector} rule exists in sidebar.css`);
    assert.ok(
      blockMatch[0].includes("white-space: nowrap"),
      `${selector} enforces white-space: nowrap`,
    );
    assert.ok(
      blockMatch[0].includes("flex-shrink: 0"),
      `${selector} enforces flex-shrink: 0`,
    );
  }

  const subfolderIconBlock = sidebarCss.match(/\.tree-subfolder-icon\s*\{[^}]*\}/);
  assert.ok(subfolderIconBlock, ".tree-subfolder-icon rule exists");
  assert.ok(
    subfolderIconBlock[0].includes("color: var(--text-muted)"),
    "folder icons use regular neutral chrome color instead of accent hues",
  );
  assert.ok(!subfolderIconBlock[0].includes("#818cf8"));

  const sourceDocIconBlock = sidebarCss.match(/\.tree-item\.kind-source\s+\.tree-icon\s*\{[^}]*\}/);
  assert.ok(sourceDocIconBlock, ".tree-item.kind-source .tree-icon rule exists");
  assert.ok(
    sourceDocIconBlock[0].includes("color: var(--text-muted)"),
    "source file icons use regular neutral chrome color instead of indigo accent",
  );
  assert.ok(!sourceDocIconBlock[0].includes("#818cf8"));
});

test("Signed desktop in-app updater config, HUD DOM, and state machine transitions", async () => {
  const {
    computeUpdateProgressPercent,
    createInitialAppUpdateState,
    formatUpdateByteProgress,
    formatVersionTag,
    shouldShowRibbonUpdateDot,
    stepAppUpdateState,
  } = await import("./index.ts");

  const tauriConf = JSON.parse(
    readFileSync(
      new URL("../src-tauri/tauri.conf.json", import.meta.url),
      "utf8",
    ),
  ) as {
    bundle?: { createUpdaterArtifacts?: boolean; targets?: string[] | string };
    plugins?: {
      updater?: { pubkey?: string; endpoints?: string[] };
    };
  };

  assert.equal(tauriConf.bundle?.createUpdaterArtifacts, true);
  assert.ok(Array.isArray(tauriConf.bundle?.targets));
  assert.equal(tauriConf.bundle?.targets?.includes("appimage"), false);
  assert.ok(tauriConf.bundle?.targets?.includes("app"));
  assert.ok(tauriConf.bundle?.targets?.includes("deb"));
  assert.ok(tauriConf.bundle?.targets?.includes("rpm"));
  assert.ok(tauriConf.bundle?.targets?.includes("nsis"));
  assert.ok((tauriConf.plugins?.updater?.pubkey ?? "").length > 40);
  assert.equal(
    tauriConf.plugins?.updater?.endpoints?.[0],
    "https://github.com/vzt7/keystave/releases/latest/download/latest.json",
  );

  assert.ok(INDEX_HTML.includes('id="ribbon-update-dot"'), "index.html contains #ribbon-update-dot");
  const settingsDialogForUpdate = readFileSync(
    new URL("./workbench/ui/SettingsDialog.tsx", import.meta.url),
    "utf8",
  );
  assert.equal(INDEX_HTML.includes('id="settings-app-update-group"'), false);
  assert.ok(
    settingsDialogForUpdate.includes('id="settings-app-update-group"'),
    "SettingsDialog.tsx contains #settings-app-update-group",
  );
  const appUpdateIslandMarkup = readFileSync(
    new URL("./workbench/ui/SettingsAppUpdateIsland.tsx", import.meta.url),
    "utf8",
  );
  for (const domId of [
    "settings-app-version-pill",
    "settings-update-status-pill",
    "settings-check-update-btn",
    "settings-install-update-btn",
    "settings-restart-update-btn",
    "settings-update-detail-card",
  ]) {
    assert.ok(
      !INDEX_HTML.includes(`id="${domId}"`),
      `Single markup source (PIT-02): #${domId} lives only in SettingsAppUpdateIsland.tsx`,
    );
    assert.ok(
      appUpdateIslandMarkup.includes(`id="${domId}"`),
      `SettingsAppUpdateIsland.tsx contains #${domId}`,
    );
  }

  let state = createInitialAppUpdateState("0.1.0");
  assert.equal(formatVersionTag(state.currentVersion), "v0.1.0");
  assert.equal(shouldShowRibbonUpdateDot(state.phase), false);

  // Silent startup failure stays calm in `idle` without surfacing an error banner.
  state = stepAppUpdateState(state, {
    type: "check_failed",
    message: "offline",
    manual: false,
  });
  assert.equal(state.phase, "idle");

  // Manual check with no newer release reports `up_to_date`.
  state = stepAppUpdateState(state, { type: "start_check" });
  assert.equal(state.phase, "checking");
  state = stepAppUpdateState(state, {
    type: "check_succeeded",
    manual: true,
    status: {
      current_version: "0.1.0",
      available: false,
      version: null,
      pub_date: null,
      body: null,
      release_url: "https://github.com/vzt7/keystave/releases/latest",
    },
  });
  assert.equal(state.phase, "up_to_date");

  // Available signed update lights up the ribbon dot and streams download -> install -> restart.
  state = stepAppUpdateState(state, {
    type: "check_succeeded",
    manual: false,
    status: {
      current_version: "0.1.0",
      available: true,
      version: "0.2.0",
      pub_date: "2026-11-16",
      body: "- Faster layout sync",
      release_url: "https://github.com/vzt7/keystave/releases/tag/v0.2.0",
    },
  });
  assert.equal(state.phase, "available");
  assert.equal(state.targetVersion, "0.2.0");
  assert.equal(shouldShowRibbonUpdateDot(state.phase), true);

  state = stepAppUpdateState(state, { type: "start_install" });
  assert.equal(state.phase, "downloading");
  state = stepAppUpdateState(state, {
    type: "install_event",
    event: { kind: "progress", downloaded_bytes: 5 * 1024 * 1024, total_bytes: 10 * 1024 * 1024 },
  });
  assert.equal(computeUpdateProgressPercent(state.downloadedBytes, state.totalBytes), 50);
  assert.equal(formatUpdateByteProgress(state.downloadedBytes, state.totalBytes), "5.0 MB / 10.0 MB (50%)");

  // Transient install failure preserves `targetVersion` so the user can retry without re-checking.
  const failedInstall = stepAppUpdateState(state, {
    type: "install_failed",
    message: "network interrupted",
  });
  assert.equal(failedInstall.phase, "error");
  assert.equal(failedInstall.targetVersion, "0.2.0");

  state = stepAppUpdateState(state, {
    type: "install_succeeded",
    version: "0.2.0",
  });
  assert.equal(state.phase, "installed");
  assert.equal(shouldShowRibbonUpdateDot(state.phase), true);
});

test("sidebar explorer defaults to collapsed subfolders & system tiers, isolates per-project state, and disables mutating menu items on cases/ & principles/", async () => {
  const {
    autoExpandActiveSourceAncestors,
    buildTierFolderContextMenuItems,
    collapseAllExplorerFolders,
    computeExplorerRowIndentPx,
    createDefaultCollapsedSidebarFolders,
    EXPLORER_CHEVRON_WIDTH_PX,
    EXPLORER_FOLDER_CHEVRON_GAP_PX,
    EXPLORER_INDENT_STEP_PX,
    EXPLORER_ROW_BASE_PAD_PX,
    remapExpandedSourceSubdirsOnMove,
    buildSidebarExplorerRows,
    syncSidebarTreeStateForProject,
  } = await import("./index.ts");
  const { wb } = await import("./workbench/core/state.ts");

  const prevSnap = wb.SNAP;
  const prevFilter = wb.activeSidebarFolderFilter;
  const prevCollapsed = wb.collapsedSidebarFolders;
  const prevExpanded = wb.expandedSourceSubdirs;
  const prevByProject = new Map(wb.sidebarTreeStateByProject);
  const prevActiveTreeProj = wb.activeSidebarTreeProjectId;

  try {
    wb.sidebarTreeStateByProject.clear();
    wb.activeSidebarTreeProjectId = "";
    wb.activeSidebarFolderFilter = "all";

    // 1. Fresh project defaults: `cases/` and `principles/` start collapsed; `sources/` starts expanded with nested subfolders collapsed
    assert.deepEqual(Array.from(createDefaultCollapsedSidebarFolders()), ["cases", "principles"]);
    syncSidebarTreeStateForProject("proj-alpha");
    wb.SNAP = {
      has_active_project: true,
      active_project_id: "proj-alpha",
      active_file_path: "cases/01-kickoff.md",
      vault_files: [
        { id: "01-kickoff", rel_path: "cases/01-kickoff.md", title: "Kickoff", kind: "case" },
        { id: "p-01", rel_path: "principles/p-01.md", title: "Principle", kind: "principle" },
        { id: "root-doc", rel_path: "sources/readme.md", title: "Readme", kind: "source" },
        { id: "deep-doc", rel_path: "sources/research/2026/deep.md", title: "Deep", kind: "source" },
      ],
      source_dirs: ["sources/research", "sources/research/2026"],
      scene: { nodes: [], edges: [] },
      overview: { recent_mutations: [] },
    } as unknown as typeof wb.SNAP;

    const initialRows = buildSidebarExplorerRows();
    const casesTier = initialRows.find((r) => r.kind === "tier-header" && r.tier === "cases");
    const principlesTier = initialRows.find((r) => r.kind === "tier-header" && r.tier === "principles");
    const sourcesTier = initialRows.find((r) => r.kind === "tier-header" && r.tier === "sources");
    assert.equal(casesTier?.kind === "tier-header" && casesTier.collapsed, true);
    assert.equal(principlesTier?.kind === "tier-header" && principlesTier.collapsed, true);
    assert.equal(sourcesTier?.kind === "tier-header" && sourcesTier.collapsed, false);
    assert.ok(
      !initialRows.some((r) => r.kind === "file" && r.fileNameLabel === "01-kickoff.md"),
      "cases/ items stay hidden while collapsed",
    );
    assert.ok(
      initialRows.some((r) => r.kind === "file" && r.fileNameLabel === "readme.md"),
      "root-level source document is visible",
    );
    const researchInit = initialRows.find(
      (r) => r.kind === "subfolder" && r.subDir === "research",
    );
    assert.ok(
      researchInit && researchInit.kind === "subfolder" && !researchInit.expanded,
      "first-level subfolder row is visible but collapsed",
    );
    assert.ok(
      !initialRows.some((r) => r.kind === "file" && r.fileNameLabel === "deep.md"),
      "nested source document starts hidden until expanded",
    );

    // 2. Auto-reveal expands only the active file's ancestor chain, and per-project state isolates across switches
    assert.equal(autoExpandActiveSourceAncestors("sources/research/2026/deep.md"), true);
    const expandedRows = buildSidebarExplorerRows();
    assert.ok(expandedRows.some((r) => r.kind === "file" && r.fileNameLabel === "deep.md"));
    assert.equal(EXPLORER_INDENT_STEP_PX, EXPLORER_CHEVRON_WIDTH_PX + EXPLORER_FOLDER_CHEVRON_GAP_PX);
    assert.equal(computeExplorerRowIndentPx(0), EXPLORER_ROW_BASE_PAD_PX);
    assert.equal(computeExplorerRowIndentPx(1), 23);
    assert.equal(computeExplorerRowIndentPx(2), 39);
    assert.equal(computeExplorerRowIndentPx(3), 55);
    const researchRow = expandedRows.find(
      (r) => r.kind === "subfolder" && r.subDir === "research",
    );
    assert.equal(
      researchRow?.kind === "subfolder" ? researchRow.indentPx : null,
      23,
      "depth-1 subfolder chevron aligns with tier folder icon (23px)",
    );
    assert.ok(
      expandedRows.some((r) => r.kind === "file" && r.entry.rel_path === "sources/readme.md"),
      "depth-1 source file stays rendered alongside depth-1 subfolder",
    );
    const yearRow = expandedRows.find(
      (r) => r.kind === "subfolder" && r.subDir === "research/2026",
    );
    assert.equal(
      yearRow?.kind === "subfolder" ? yearRow.indentPx : null,
      39,
      "depth-2 subfolder chevron aligns with depth-1 folder icon (39px)",
    );
    const deepRow = expandedRows.find(
      (r) => r.kind === "file" && r.entry.rel_path === "sources/research/2026/deep.md",
    );
    assert.equal(
      deepRow?.kind === "file" ? deepRow.indentPx : null,
      55,
      "depth-3 file icon aligns with depth-2 folder icon (55px)",
    );

    syncSidebarTreeStateForProject("proj-beta");
    assert.equal(wb.expandedSourceSubdirs.size, 0, "new project starts with clean collapsed subfolders");
    assert.equal(wb.collapsedSidebarFolders.has("cases"), true);

    syncSidebarTreeStateForProject("proj-alpha");
    assert.deepEqual(Array.from(wb.expandedSourceSubdirs), ["research", "research/2026"]);

    // 3. Remapping on folder rename/move and Collapse All
    const remapped = remapExpandedSourceSubdirsOnMove(
      wb.expandedSourceSubdirs,
      "research",
      "archive/research-v2",
    );
    assert.deepEqual(Array.from(remapped), ["archive/research-v2", "archive/research-v2/2026"]);

    collapseAllExplorerFolders();
    assert.equal(wb.expandedSourceSubdirs.size, 0);
    assert.deepEqual(Array.from(wb.collapsedSidebarFolders).sort(), ["cases", "principles", "sources"]);

    // 4. Tier folder context menu: `sources/` exposes New Document / New Subfolder / Reveal, while `cases/` and `principles/` expose only Reveal (no permanently disabled items)
    assert.deepEqual(buildTierFolderContextMenuItems("sources"), [
      { id: "new_note", i18nKey: "tree.ctxNewNote", disabled: false },
      { id: "new_folder", i18nKey: "tree.ctxNewFolder", disabled: false },
      { id: "reveal_in_finder", i18nKey: "tree.ctxRevealInFinder", disabled: false },
    ]);
    for (const systemTier of ["cases", "principles"] as const) {
      assert.deepEqual(buildTierFolderContextMenuItems(systemTier), [
        { id: "reveal_in_finder", i18nKey: "tree.ctxRevealInFinder", disabled: false },
      ]);
    }
  } finally {
    wb.SNAP = prevSnap;
    wb.activeSidebarFolderFilter = prevFilter;
    wb.collapsedSidebarFolders = prevCollapsed;
    wb.expandedSourceSubdirs = prevExpanded;
    wb.sidebarTreeStateByProject = prevByProject;
    wb.activeSidebarTreeProjectId = prevActiveTreeProj;
  }

  const sidebarCss = readFileSync(new URL("./styles/sidebar.css", import.meta.url), "utf8");
  assert.ok(sidebarCss.includes(".ks-tree-ctx-item.is-disabled"));
  assert.ok(
    sidebarCss.includes(".tree-group-header.tree-folder-row > .tree-folder-left"),
    "tier header left stack overrides generic .tree-group-header gap for icon alignment",
  );
  assert.match(
    sidebarCss,
    /\.tree-folder-chevron\s*\{[^}]*width:\s*12px;/,
    "folder chevron locks exact 12px column width for child icon alignment",
  );
});

test("multi-app Open With split button model, colored brand icons, and IDE exclusion invariants", async () => {
  const {
    buildBrowserFallbackOpenTargets,
    formatOpenTargetCategoryHeading,
    formatOpenTargetMenuLabel,
    formatOpenTargetPrimaryLabel,
    formatOpenTargetPrimaryTitle,
    groupOpenTargets,
    isValidOpenTargetId,
    OPEN_TARGET_STORAGE_KEY,
    readPersistedOpenTargetId,
    resolveDefaultFileManagerTargetId,
    resolveOpenTargetIconSvg,
    resolvePreferredOpenTarget,
    writePersistedOpenTargetId,
  } = await import("./index.ts");

  assert.equal(resolveDefaultFileManagerTargetId("macos"), "finder");
  assert.equal(resolveDefaultFileManagerTargetId("windows"), "explorer");
  assert.equal(resolveDefaultFileManagerTargetId("linux"), "file_manager");

  // Strict non-IDE whitelist
  for (const allowed of ["finder", "obsidian", "typora", "ghostty", "warp", "iterm2", "terminal", "windows_terminal", "powershell"]) {
    assert.equal(isValidOpenTargetId(allowed), true, `${allowed} should be allowed`);
  }
  for (const excludedIde of ["cursor", "vscode", "windsurf", "zed", "antigravity", "sublime"]) {
    assert.equal(isValidOpenTargetId(excludedIde), false, `${excludedIde} IDE must stay excluded`);
  }

  // Remember-last persistence and uninstalled-app fallback
  const mem = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => {
      mem.set(k, v);
    },
  };
  const targets = [
    { id: "finder" as const, label: "Finder", category: "file_manager" as const },
    { id: "obsidian" as const, label: "Obsidian", category: "notes" as const, obsidian_vault_registered: false },
    { id: "ghostty" as const, label: "Ghostty", category: "terminal" as const },
  ];
  assert.equal(resolvePreferredOpenTarget(targets, readPersistedOpenTargetId(mockStorage)).id, "finder");

  writePersistedOpenTargetId("obsidian", mockStorage);
  assert.equal(mem.get(OPEN_TARGET_STORAGE_KEY), "obsidian");
  assert.equal(resolvePreferredOpenTarget(targets, readPersistedOpenTargetId(mockStorage)).id, "obsidian");

  // When Obsidian is uninstalled on another session, automatically fall back to OS file manager.
  const withoutObsidian = targets.filter((t) => t.id !== "obsidian");
  assert.equal(resolvePreferredOpenTarget(withoutObsidian, readPersistedOpenTargetId(mockStorage)).id, "finder");
  assert.deepEqual(
    buildBrowserFallbackOpenTargets("windows").map((t) => t.id),
    ["explorer"],
  );

  // Localization labels & grouping
  assert.equal(formatOpenTargetPrimaryLabel(targets[1], "zh"), "在 Obsidian 中打开");
  assert.equal(formatOpenTargetPrimaryLabel(targets[1], "en"), "Open in Obsidian");
  assert.equal(formatOpenTargetPrimaryTitle(targets[2], "zh"), "在 Ghostty 中打开项目目录");
  assert.equal(
    formatOpenTargetMenuLabel({ id: "terminal", label: "Terminal" }, "zh"),
    "终端",
  );
  assert.equal(formatOpenTargetCategoryHeading("notes", "zh"), "笔记应用");
  assert.equal(formatOpenTargetCategoryHeading("terminal", "en"), "Terminal");

  const grouped = groupOpenTargets(targets);
  assert.deepEqual(
    grouped.map((g) => g.category),
    ["file_manager", "notes", "terminal"],
  );

  // Colored vector brand icons (no linearGradient id collisions)
  const expectedBrandColors: Array<[Parameters<typeof resolveOpenTargetIconSvg>[0], string]> = [
    ["finder", "#2A8AF6"],
    ["explorer", "#FBBF24"],
    ["obsidian", "#7C3AED"],
    ["typora", "#E14B4B"],
    ["ghostty", "#7AA2F7"],
    ["warp", "#2DD4BF"],
    ["iterm2", "#22C55E"],
    ["windows_terminal", "#60A5FA"],
    ["terminal", "#3F3F46"],
  ];
  for (const [id, hex] of expectedBrandColors) {
    const svg = resolveOpenTargetIconSvg(id);
    assert.ok(svg.includes(hex), `expected brand color ${hex} in SVG for ${id}`);
    assert.ok(!svg.includes("<linearGradient"), `SVG for ${id} avoids linearGradient IDs`);
  }

  // HUD markup and CSS invariants
  assert.ok(INDEX_HTML.includes('id="top-open-target-split"'));
  assert.ok(INDEX_HTML.includes('id="top-open-target-menu-btn"'));
  assert.ok(INDEX_HTML.includes('class="ks-open-target-divider"'));

  const topbarCss = readFileSync(new URL("./styles/topbar.css", import.meta.url), "utf8");
  const modalsCss = readFileSync(new URL("./styles/modals-and-plugins.css", import.meta.url), "utf8");
  assert.ok(topbarCss.includes(".ks-open-target-split"));
  assert.ok(modalsCss.includes(".ks-open-target-portal"));
  assert.ok(!topbarCss.includes("border-left"), "split divider avoids border-left");
});

test("canvas.view host markup, CSS rules, droplist rows, and toolbar view switching", async () => {
  // Static markup & CSS contracts in index.html + canvas-stage.css
  assert.ok(INDEX_HTML.includes('id="ks-canvas-view-host"'));
  assert.ok(INDEX_HTML.includes('id="view-mode-droplist-plugins"'));
  assert.ok(INDEX_HTML.includes('data-canvas-view="builtin"'));
  assert.ok(WORKBENCH_CSS.includes(".ks-canvas-view-host[hidden]"));
  assert.ok(WORKBENCH_CSS.includes(".graph-canvas-wrap[hidden]"));
  assert.ok(INDEX_HTML.includes('id="pane-tab-context"'));
  assert.ok(
    WORKBENCH_CSS.includes('#ks-graph-pane:not([data-canvas-view="builtin"]) #layout-dropdown-wrap'),
  );
  assert.ok(
    WORKBENCH_CSS.includes('#ks-graph-pane:not([data-canvas-view="builtin"]) #canvas-zoom-hud'),
  );
  assert.ok(
    WORKBENCH_CSS.includes('#ks-graph-pane:not([data-canvas-view="builtin"]) #view-mode-angle-badge'),
  );
  assert.ok(
    WORKBENCH_CSS.includes('#ks-graph-pane:not([data-canvas-view="builtin"]) #ks-perf-hud'),
  );
  assert.ok(
    WORKBENCH_CSS.includes(".pane-tab-context .ks-jump-return-pill"),
  );

  // Runtime droplist & switching test using lightweight fake DOM elements
  const makeFakeEl = (tagName = "div") => {
    const attrs = new Map<string, string>();
    const classes = new Set<string>();
    const children: any[] = [];
    let innerHtml = "";
    let text = "";
    const el: any = {
      tagName: tagName.toUpperCase(),
      id: "",
      type: "",
      hidden: false,
      clientWidth: 960,
      clientHeight: 640,
      offsetTop: 0,
      offsetHeight: 28,
      style: {
        transition: "",
        opacity: "",
        height: "",
        transform: "",
        removeProperty() {},
      },
      dataset: {} as Record<string, string>,
      children,
      childNodes: children,
      classList: {
        add(...names: string[]) {
          for (const n of names) classes.add(n);
        },
        remove(...names: string[]) {
          for (const n of names) classes.delete(n);
        },
        toggle(name: string, force?: boolean) {
          const on = force !== undefined ? force : !classes.has(name);
          if (on) classes.add(name);
          else classes.delete(name);
          return on;
        },
        contains(name: string) {
          return classes.has(name);
        },
      },
      get className() {
        return Array.from(classes).join(" ");
      },
      set className(val: string) {
        classes.clear();
        for (const c of val.split(/\s+/).filter(Boolean)) classes.add(c);
      },
      get innerHTML() {
        return innerHtml;
      },
      set innerHTML(val: string) {
        innerHtml = val;
        if (!val) children.length = 0;
      },
      get textContent() {
        if (text) return text;
        return children.map((c) => c.textContent).join("");
      },
      set textContent(val: string) {
        text = String(val ?? "");
      },
      setAttribute(k: string, v: string) {
        attrs.set(k, String(v));
        if (k.startsWith("data-")) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          el.dataset[camel] = String(v);
        }
      },
      getAttribute(k: string) {
        return attrs.get(k) ?? null;
      },
      removeAttribute(k: string) {
        attrs.delete(k);
      },
      hasAttribute(k: string) {
        return attrs.has(k);
      },
      appendChild(child: any) {
        children.push(child);
        return child;
      },
      prepend(...nodes: any[]) {
        children.unshift(...nodes);
      },
      append(...nodes: any[]) {
        for (const n of nodes) children.push(n);
      },
      replaceChildren(...nodes: any[]) {
        children.length = 0;
        children.push(...nodes);
      },
      matches() {
        return false;
      },
      querySelector(sel: string) {
        if (sel === ":scope > .ks-menu-hover-pill") {
          return children.find((c) => c.classList.contains("ks-menu-hover-pill")) ?? null;
        }
        return el.querySelectorAll(sel)[0] ?? null;
      },
      querySelectorAll(sel: string) {
        const out: any[] = [];
        const walk = (node: any) => {
          for (const ch of node.children ?? []) {
            if (sel === "[data-canvas-view]" && typeof ch.dataset?.canvasView === "string") {
              out.push(ch);
            } else if (sel === "[data-view-preset]" && typeof ch.dataset?.viewPreset === "string") {
              out.push(ch);
            } else if (sel === ".ks-droplist-item.active" && ch.classList?.contains("active")) {
              out.push(ch);
            } else if (sel === "#view-mode-droplist-plugins" && ch.id === "view-mode-droplist-plugins") {
              out.push(ch);
            }
            walk(ch);
          }
        };
        walk(el);
        return out;
      },
    };
    return el;
  };

  const graphPane = makeFakeEl("section");
  graphPane.id = "ks-graph-pane";
  graphPane.setAttribute("data-canvas-view", "builtin");
  const graphWrap = makeFakeEl("div");
  const viewHostEl = makeFakeEl("div");
  viewHostEl.id = "ks-canvas-view-host";
  viewHostEl.hidden = true;
  const viewCycleBtn = makeFakeEl("button");
  viewCycleBtn.id = "view-mode-cycle-btn";
  const viewLabelEl = makeFakeEl("span");
  viewLabelEl.id = "view-mode-trigger-label";
  const viewBadgeEl = makeFakeEl("span");
  viewBadgeEl.id = "view-mode-angle-badge";
  const viewMenuEl = makeFakeEl("div");
  viewMenuEl.id = "view-mode-droplist-menu";
  const preset2d = makeFakeEl("button");
  preset2d.setAttribute("data-view-preset", "2d_workflow");
  const preset3d = makeFakeEl("button");
  preset3d.setAttribute("data-view-preset", "3d_iso");
  const pluginsContainer = makeFakeEl("div");
  pluginsContainer.id = "view-mode-droplist-plugins";
  pluginsContainer.hidden = true;
  viewMenuEl.append(preset2d, preset3d, pluginsContainer);

  const byId = new Map<string, any>([
    ["ks-graph-pane", graphPane],
    ["ks-canvas-view-host", viewHostEl],
    ["view-mode-cycle-btn", viewCycleBtn],
    ["view-mode-trigger-label", viewLabelEl],
    ["view-mode-angle-badge", viewBadgeEl],
    ["view-mode-droplist-menu", viewMenuEl],
    ["view-mode-droplist-plugins", pluginsContainer],
  ]);

  const origDoc = (globalThis as any).document;
  const prevPluginHost = wb.pluginHost;
  const prevViewMode = wb.activeViewMode;
  const prevViewPreset = wb.activeViewPreset;
  const prevLang = wb.currentLang;

  try {
    (globalThis as any).document = {
      getElementById: (id: string) => byId.get(id) ?? null,
      querySelector: (sel: string) => (sel === ".graph-canvas-wrap" ? graphWrap : null),
      querySelectorAll: () => [],
      createElement: (tag: string) => makeFakeEl(tag),
    };

    const { activateCanvasView, applyViewPreset, cycleViewPresetOrMode } = await import("./index.ts");
    const env: PluginHostEnvironment = {
      getSnapshot: () => ({} as any),
      getLang: () => "zh",
      getSelectedNodeIds: () => [],
      getHoveredNodeId: () => null,
      getViewportState: () => ({
        mode: "3d",
        zoom: 1,
        panX: 0,
        panY: 0,
        layoutAlgo: "dag_layered",
        themeId: "cosmos",
      }),
      focusNode() {},
      focusTerritory() {},
      selectNodes() {},
      pulseNodes() {},
      setSpotlight() {},
      getSpotlight: () => null,
      setViewportDimension() {},
      setLayoutAlgorithm() {},
      openFile: async () => {},
      scrollToNode() {},
      openAgentWithPrompt() {},
      showToast() {},
      activateSidebarTab() {},
      activateBottomDockTab() {},
      activateRightDrawerTab() {},
    };
    const host = new KeystavePluginHost(env);
    wb.pluginHost = host;
    wb.currentLang = "zh";
    let disposedCount = 0;

    await host.registerPlugin(
      defineKeystavePlugin({
        manifest: {
          id: "ext.test-board",
          name: "Test Board",
          version: "1.0.0",
          description: "Toolbar droplist switch test",
          slots: ["canvas.view"],
        },
        activate(ctx) {
          ctx.registerCanvasView({
            id: "board-view",
            label: { zh: "文档看板", en: "Board View" },
            badge: "BOARD",
            mount(hostNode) {
              const marker = makeFakeEl("div");
              marker.textContent = "board-mounted";
              hostNode.appendChild(marker);
              return {
                reveal() {},
                dispose() {
                  disposedCount++;
                },
              };
            },
          });
        },
      }),
      { forceEnable: true },
    );

    syncUnifiedToolbarDropdownUi();
    assert.equal(pluginsContainer.hidden, false);
    const pluginBtns = pluginsContainer.querySelectorAll("[data-canvas-view]");
    assert.equal(pluginBtns.length, 1);
    assert.equal(pluginBtns[0].dataset.canvasView, "board-view");
    assert.ok(pluginBtns[0].textContent.includes("文档看板"));
    assert.ok(pluginBtns[0].textContent.includes("BOARD"));

    assert.equal(activateCanvasView("board-view", { persist: false, announce: false }), true);
    assert.equal(wb.activeCanvasViewId, "board-view");
    assert.equal(graphPane.getAttribute("data-canvas-view"), "board-view");
    assert.equal(graphWrap.hidden, true);
    assert.equal(viewHostEl.hidden, false);
    assert.equal(viewLabelEl.textContent, "文档看板");
    assert.equal(viewLabelEl.hasAttribute("data-i18n"), false);
    assert.equal(pluginBtns[0].classList.contains("active"), true);
    assert.equal(preset3d.classList.contains("active"), false);

    // Clicking cycle button returns from plugin view back to built-in view preset
    const returnedPreset = cycleViewPresetOrMode();
    assert.equal(returnedPreset, wb.activeViewPreset);
    assert.equal(wb.activeCanvasViewId, "builtin");
    assert.equal(disposedCount, 1);
    assert.equal(graphPane.getAttribute("data-canvas-view"), "builtin");
    assert.equal(graphWrap.hidden, false);
    assert.equal(viewHostEl.hidden, true);

    // Switching directly back to a plugin view and leaving via applyViewPreset
    assert.equal(activateCanvasView("board-view", { persist: false, announce: false }), true);
    applyViewPreset("2d_workflow", false);
    assert.equal(wb.activeCanvasViewId, "builtin");
    assert.equal(disposedCount, 2);
    assert.equal(preset2d.classList.contains("active"), true);
  } finally {
    resetCanvasViewHostForTest();
    wb.pluginHost = prevPluginHost;
    wb.activeViewMode = prevViewMode;
    wb.activeViewPreset = prevViewPreset;
    wb.currentLang = prevLang;
    if (origDoc === undefined) delete (globalThis as any).document;
    else (globalThis as any).document = origDoc;
  }
});

test("Jump-return HUD scopes history per canvas view, docks inline in Kanban without spatial obstruction, and clears on project switch", async () => {
  const { Window } = await import("happy-dom");
  const {
    activateBuiltinCanvasView,
    activateCanvasView,
    clearJumpReturnStack,
    formatJumpReturnDisplayLabel,
    hasJumpReturnForActiveView,
    popJumpReturnPoint,
    pushJumpReturnPoint,
    renderJumpReturnBar,
    resetCanvasViewHostForTest,
    setHeadlessTestSnapshot,
  } = await import("./index.ts");
  const { applySnapshotToWorkspace } = await import("./workbench/workspaceSync.ts");
  const { applyLanguage } = await import("./workbench/language.ts");
  const { getActiveCanvasViewHandle, setActiveCanvasViewHandle } = await import(
    "./workbench/canvasView/reveal.ts"
  );

  const prevDoc = (globalThis as any).document;
  const prevSNAP = wb.SNAP;
  const prevLang = wb.currentLang;
  const prevFocused = wb.focusedNodeId;
  const prevSelected = new Set(wb.selectedNodeIds);
  const prevActiveViewId = wb.activeCanvasViewId;
  const prevViewHandle = getActiveCanvasViewHandle();
  const prevPluginHost = wb.pluginHost;
  const prevLastViewportProj = wb.lastRestoredViewportProjectId;
  const prevLastViewProj = wb.lastRestoredCanvasViewProjectId;
  const prevMotionEnergy = wb.cameraMotionEnergy;

  const domWindow = new Window({ url: "http://localhost/" });
  const doc = domWindow.document;
  doc.body.innerHTML = `
    <div class="ks-workspace" id="ks-workspace" data-sidebar-state="pinned">
      <section class="ks-graph-pane" id="ks-graph-pane" data-canvas-view="builtin">
        <div class="pane-tab-bar">
          <div class="pane-tab-group"></div>
          <div class="pane-tab-context" id="pane-tab-context"></div>
          <div class="pane-tab-group"></div>
        </div>
        <div class="ks-entity-filter-pill" id="ks-entity-filter-pill"></div>
        <div class="ks-canvas-node-detail-host" id="ks-canvas-node-detail-host"></div>
        <div class="graph-canvas-wrap">
          <button id="canvas-help-btn" class="canvas-help-btn active"></button>
          <div class="canvas-help-popover open" id="canvas-help-popover"></div>
        </div>
        <div class="ks-canvas-view-host" id="ks-canvas-view-host" hidden></div>
      </section>
    </div>
  `;

  try {
    (globalThis as any).document = doc;
    setHeadlessTestSnapshot({
      active_project_id: "proj-jump-a",
      projects: [],
      active_dimension: "2.5d",
      active_theme_id: "studio",
      active_branch_id: "main",
      show_what_if_overlay: false,
      scrubber_timestamp: null,
      highlighted_entity: null,
      active_file_path: "cases/01-gateway-outage.md",
      active_file_content: "",
      entity_names: [],
      vault_files: [
        {
          id: "01-gateway-outage",
          rel_path: "cases/01-gateway-outage.md",
          title: "API 网关连接池耗尽复盘",
          kind: "case",
        },
      ],
      overview: {
        total_cases: 1,
        active_nodes: 2,
        falsified_nodes: 0,
        stale_nodes: 0,
        total_edges: 0,
        total_principles: 0,
        branches: ["main"],
        recent_mutations: [],
      },
      latest_frame: {
        frame_time_micros: 0,
        node_count: 2,
        edge_count: 0,
        active_visible_nodes_at_scrubber: 2,
        restored_falsified_nodes_at_scrubber: 0,
      },
      scene: {
        nodes: [
          {
            node_id: "#f-101",
            case_id: "01-gateway-outage",
            branch_id: "main",
            track: "main",
            kind: "fact",
            class: "evidence",
            rank: 1,
            content: "上游重试风暴导致连接池在峰值阶段彻底打满",
            status: "active",
            event_time: "2026-06-01",
            recorded_at: "2026-06-01T00:00:00Z",
            invalidated_at: null,
            mesh_shape: "cube",
            line_number: 4,
            pos_2d: { x: 0, y: 0, z: 0 },
            pos_2_5d: { x: 0, y: 0, z: 0 },
            pos_3d: { x: 0, y: 0, z: 0 },
          },
          {
            node_id: "#d-202",
            case_id: "01-gateway-outage",
            branch_id: "main",
            track: "main",
            kind: "decision",
            class: "decision",
            rank: 4,
            content: "上线自适应熔断与重试退避策略",
            status: "active",
            event_time: "2026-06-02",
            recorded_at: "2026-06-02T00:00:00Z",
            invalidated_at: null,
            mesh_shape: "citadel",
            line_number: 8,
            pos_2d: { x: 200, y: 0, z: 0 },
            pos_2_5d: { x: 200, y: 0, z: 0 },
            pos_3d: { x: 200, y: 0, z: 0 },
          },
        ],
        edges: [],
        entity_ribbons: {},
      },
    } as any);

    wb.lastRestoredViewportProjectId = "proj-jump-a";
    wb.lastRestoredCanvasViewProjectId = "proj-jump-a";
    wb.currentLang = "zh";
    wb.activeCanvasViewId = "builtin";
    clearJumpReturnStack();

    // 1. Default label helper omits 「...」· #id boilerplate, and legacy badges strip cleanly
    assert.equal(formatJumpReturnDisplayLabel("「上游重试风暴」· #f-101"), "上游重试风暴");
    assert.equal(formatJumpReturnDisplayLabel("  2025 W 合伙立项  "), "2025 W 合伙立项");

    wb.focusedNodeId = "f-101";
    wb.selectedNodeIds = new Set(["f-101"]);
    pushJumpReturnPoint();
    assert.equal(wb.jumpReturnStack.length, 1);
    assert.ok(!wb.jumpReturnStack[0].label.includes("#f-101"));
    assert.ok(!wb.jumpReturnStack[0].label.includes("「"));

    // 2. Pill mounts directly onto #ks-graph-pane (sibling of .graph-canvas-wrap and plugin view host),
    //    omits dot & "返回 ·", hides depth badge at depth 1, and reuses the same DOM buttons across updates
    const pill = doc.getElementById("ks-jump-return-pill") as HTMLElement | null;
    assert.ok(pill, "#ks-jump-return-pill should be created");
    assert.equal(pill.parentElement?.id, "ks-graph-pane");
    assert.equal(pill.hidden, false);
    assert.ok(pill.classList.contains("visible"));
    assert.equal(pill.querySelector(".ks-jump-return-dot"), null);

    const backBtn = pill.querySelector("#ks-jump-return-back-btn") as HTMLButtonElement;
    const clearBtn = pill.querySelector("#ks-jump-return-clear-btn") as HTMLButtonElement;
    const depthEl = pill.querySelector(".ks-jump-return-depth") as HTMLElement;
    const textEl = pill.querySelector(".ks-jump-return-text") as HTMLElement;
    assert.equal(depthEl.hidden, true);
    assert.ok(!textEl.textContent?.includes("返回 ·"));
    assert.ok(backBtn.title.includes("返回：") && backBtn.title.includes("Alt+←"));
    assert.equal(clearBtn.title, "清空跳转记录");

    // 3. Depth 2 shows numeric counter without noisy prefix; repeated renders preserve DOM identity (PIT-21)
    wb.focusedNodeId = "d-202";
    wb.selectedNodeIds = new Set(["d-202"]);
    pushJumpReturnPoint();
    assert.equal(wb.jumpReturnStack.length, 2);
    assert.equal(depthEl.hidden, false);
    assert.equal(depthEl.textContent, "2");
    renderJumpReturnBar();
    assert.equal(pill.querySelector("#ks-jump-return-back-btn"), backBtn);
    assert.equal(pill.querySelector("#ks-jump-return-clear-btn"), clearBtn);

    // 4. Language switching updates localized button tooltips & aria-labels even without snapshots
    applyLanguage("en");
    assert.ok(backBtn.title.includes("Back to ") && backBtn.title.includes("Alt+Left"));
    assert.equal(backBtn.getAttribute("aria-label"), backBtn.title);
    assert.equal(clearBtn.title, "Clear jump history");
    assert.equal(clearBtn.getAttribute("aria-label"), "Clear jump history");

    // 5. Switching to a plugin canvas view (Kanban):
    //    - hides spatial-canvas jump history (`originViewId: "builtin"`) instead of obstructing Kanban
    //    - reparents `#ks-entity-filter-pill` into `#pane-tab-context` and dismisses `#canvas-help-popover`
    //    - isolates new jump points pushed in Kanban into `#pane-tab-context` and pops via CanvasViewHandle
    //    - returning to `"builtin"` restores `#ks-jump-return-pill` and `#ks-entity-filter-pill` onto `#ks-graph-pane`
    const forwardedTargets: unknown[] = [];
    const viewHost = new KeystavePluginHost({
      getSnapshot: () => wb.SNAP as any,
      getLang: () => wb.currentLang,
      getSelectedNodeIds: () => Array.from(wb.selectedNodeIds),
      getHoveredNodeId: () => wb.hoveredNodeId,
      getViewportState: () => ({
        mode: "3d",
        zoom: 1,
        panX: 0,
        panY: 0,
        layoutAlgo: "dag_layered",
        themeId: "Studio",
      }),
      focusNode() {},
      focusTerritory() {},
      selectNodes() {},
      pulseNodes() {},
      setSpotlight() {},
      getSpotlight: () => null,
      setViewportDimension() {},
      setLayoutAlgorithm() {},
      openFile: async () => {},
      scrollToNode() {},
      openAgentWithPrompt() {},
      showToast() {},
      activateSidebarTab() {},
      activateBottomDockTab() {},
      activateRightDrawerTab() {},
    });
    await viewHost.registerPlugin(
      defineKeystavePlugin({
        manifest: {
          id: "ext.board-view-jump-test",
          name: "Board Test",
          version: "1.0.0",
          description: "Test view-scoped jump history",
          slots: ["canvas.view"],
        },
        activate(ctx) {
          ctx.registerCanvasView({
            id: "ext.board-view",
            label: "Board",
            mount() {
              return {
                reveal(target) {
                  forwardedTargets.push(target);
                },
                dispose() {},
              };
            },
          });
        },
      }),
      { forceEnable: true },
    );
    wb.pluginHost = viewHost;

    assert.equal(hasJumpReturnForActiveView(), true);
    assert.equal(activateCanvasView("ext.board-view", { persist: false, announce: false }), true);
    assert.equal(hasJumpReturnForActiveView(), false);
    assert.equal(pill.hidden, true);
    assert.equal(pill.classList.contains("visible"), false);
    assert.equal(await popJumpReturnPoint(), null);
    assert.equal(wb.jumpReturnStack.length, 2, "builtin jump entries stay intact when switching back");

    const entityPill = doc.getElementById("ks-entity-filter-pill")!;
    assert.equal(entityPill.parentElement?.id, "pane-tab-context");
    assert.equal(doc.getElementById("canvas-help-popover")?.classList.contains("open"), false);
    assert.equal(doc.getElementById("canvas-help-btn")?.classList.contains("active"), false);

    wb.focusedNodeId = "f-101";
    wb.selectedNodeIds = new Set(["f-101"]);
    pushJumpReturnPoint();
    assert.equal(hasJumpReturnForActiveView(), true);
    assert.equal(pill.parentElement?.id, "pane-tab-context");
    assert.equal(pill.hidden, false);
    assert.equal(depthEl.hidden, true, "depth counter counts only active view entries");

    wb.cameraMotionEnergy = 0;
    const poppedInPlugin = await popJumpReturnPoint();
    assert.equal(poppedInPlugin?.nodeId, "f-101");
    assert.equal(poppedInPlugin?.originViewId, "ext.board-view");
    assert.equal(wb.cameraMotionEnergy, 0);
    assert.deepEqual(forwardedTargets, [{ kind: "node", nodeId: "f-101", branchId: "main" }]);
    assert.equal(pill.hidden, true);

    activateBuiltinCanvasView({ persist: false });
    assert.equal(entityPill.parentElement?.id, "ks-graph-pane");
    assert.equal(entityPill.nextElementSibling?.id, "ks-canvas-node-detail-host");
    assert.equal(pill.parentElement?.id, "ks-graph-pane");
    assert.equal(pill.hidden, false);
    assert.equal(depthEl.hidden, false);
    assert.equal(depthEl.textContent, "2");

    // 6. Project switch via applySnapshotToWorkspace clears the old project's jump-return stack
    const switchedSnap = {
      ...wb.SNAP!,
      active_project_id: "proj-jump-b",
      latest_frame: {
        ...wb.SNAP!.latest_frame,
        node_count: 0,
        edge_count: 0,
        active_visible_nodes_at_scrubber: 0,
        restored_falsified_nodes_at_scrubber: 0,
      },
      scene: {
        nodes: [],
        edges: [],
        entity_ribbons: {},
      },
    };
    wb.SNAP = switchedSnap;
    applySnapshotToWorkspace(switchedSnap, "switch_project");
    assert.equal(wb.jumpReturnStack.length, 0);
    assert.equal(pill.hidden, true);
    assert.equal(pill.classList.contains("visible"), false);

    // 7. CSS & drawer outside-click contracts
    const overviewCss = readFileSync(new URL("./styles/overview-and-hud.css", import.meta.url), "utf8");
    const sidebarCss = readFileSync(new URL("./styles/sidebar.css", import.meta.url), "utf8");
    const drawerSrc = readFileSync(new URL("./workbench/editor/documentDrawer.ts", import.meta.url), "utf8");
    const jumpCssSection = overviewCss.slice(overviewCss.indexOf(".ks-jump-return-pill"));
    assert.ok(jumpCssSection.includes("top: 48px;"));
    assert.ok(jumpCssSection.includes("border-radius: 6px;"));
    assert.ok(
      jumpCssSection.includes('.ks-workspace[data-sidebar-state="pinned"] .ks-jump-return-pill'),
    );
    assert.ok(jumpCssSection.includes("left: calc(var(--sidebar-width) + 12px);"));
    assert.ok(jumpCssSection.includes(".pane-tab-context .ks-jump-return-pill"));
    assert.ok(jumpCssSection.includes("position: static;"));
    assert.ok(!jumpCssSection.includes("999px"), "DESIGN.md bans 999px stadium pills");
    assert.ok(!jumpCssSection.includes("border-left"), "DESIGN.md bans border-left dividers/highlights");
    assert.ok(
      sidebarCss.includes('.ks-workspace[data-sidebar-resizing="true"] .ks-jump-return-pill'),
    );
    assert.ok(drawerSrc.includes('"#ks-jump-return-pill"'));
  } finally {
    resetCanvasViewHostForTest();
    clearJumpReturnStack();
    setActiveCanvasViewHandle(prevViewHandle);
    wb.pluginHost = prevPluginHost;
    wb.activeCanvasViewId = prevActiveViewId;
    wb.cameraMotionEnergy = prevMotionEnergy;
    wb.lastRestoredViewportProjectId = prevLastViewportProj;
    wb.lastRestoredCanvasViewProjectId = prevLastViewProj;
    wb.focusedNodeId = prevFocused;
    wb.selectedNodeIds = prevSelected;
    if (wb.currentLang !== prevLang) {
      applyLanguage(prevLang);
    }
    if (prevSNAP) {
      setHeadlessTestSnapshot(prevSNAP);
    } else {
      wb.SNAP = null;
    }
    if (prevDoc === undefined) delete (globalThis as any).document;
    else (globalThis as any).document = prevDoc;
  }
});

test("Slice 2 structured inspector actions, modal markup, and what-if baseline_changed guards", async () => {
  const { resolveStructuredInspectorActions } = await import("./index.ts");
  assert.ok(
    !INDEX_HTML.includes('id="node-inspector-modal"'),
    "Single markup source (PIT-02): #node-inspector-modal lives only in NodeInspectorDialog.tsx",
  );
  const nodeInspectorMarkup = readFileSync(
    new URL("./workbench/ui/NodeInspectorDialog.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(nodeInspectorMarkup.includes('id="node-inspector-modal"'));
  assert.ok(nodeInspectorMarkup.includes('id="node-inspector-edges-list"'));
  assert.ok(nodeInspectorMarkup.includes('id="node-inspector-delete-btn"'));
  assert.ok(nodeInspectorMarkup.includes('id="node-inspector-promote-btn"'));

  const baseNode = {
    node_id: "g-01",
    branch_id: "main",
    case_id: "demo",
    tier: "case",
    track: "Core",
    kind: "principle",
    class: "principle" as const,
    maturity: "working" as const,
    rank: 6,
    status: "active",
    mesh_shape: "hex_prism",
    event_time: "2026-06-01",
    recorded_at: "2026-06-01",
    invalidated_at: null,
    content: "Candidate principle node",
    line_number: 10,
    sources: [],
    pos_2d: { x: 0, y: 0, z: 0 },
    pos_2_5d: { x: 0, y: 0, z: 0 },
    pos_3d: { x: 0, y: 0, z: 0 },
  };
  assert.deepEqual(
    resolveStructuredInspectorActions({ node: baseNode }).map((a) => a.key),
    ["edit-node", "promote-principle"],
  );
  assert.deepEqual(
    resolveStructuredInspectorActions({ node: { ...baseNode, tier: "principle" } }),
    [],
  );
  assert.deepEqual(
    resolveStructuredInspectorActions({ node: baseNode, isHistoricalScrub: true }),
    [],
  );
  assert.deepEqual(
    resolveStructuredInspectorActions({ node: baseNode, readOnlyNewerFormat: true }),
    [],
  );

  const whatIfDockSrc = readFileSync(
    new URL("./workbench/ui/WhatIfDockIsland.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(whatIfDockSrc.includes("detail?.baseline_changed"));
  assert.ok(whatIfDockSrc.includes("d.baseline_changed"));
  assert.ok(whatIfDockSrc.includes("read_only_newer_format"));
});

test("Slice 3 mode library Settings UI, create-project user library bar, and /mode slash command", async () => {
  const settingsDialogMarkup = readFileSync(
    new URL("./workbench/ui/SettingsDialog.tsx", import.meta.url),
    "utf8",
  );
  assert.equal(INDEX_HTML.includes('id="settings-mode-library-group"'), false);
  assert.ok(settingsDialogMarkup.includes('id="settings-mode-library-group"'));
  const modeLibIslandMarkup = readFileSync(
    new URL("./workbench/ui/SettingsModeLibraryIsland.tsx", import.meta.url),
    "utf8",
  );
  for (const id of ["mode-library-list", "mode-yaml-editor-panel", "mode-unclassified-strip"]) {
    assert.ok(
      !INDEX_HTML.includes(`id="${id}"`),
      `Single markup source (PIT-02): #${id} lives only in SettingsModeLibraryIsland.tsx`,
    );
    assert.ok(modeLibIslandMarkup.includes(`id="${id}"`));
  }
  const projectDialogsMarkup = readFileSync(
    new URL("./workbench/ui/ProjectDialogs.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(projectDialogsMarkup.includes('id="new-proj-user-modes-bar"'));
  assert.equal(
    projectDialogsMarkup.includes('id="new-proj-agent-custom-mode-toggle"'),
    false,
    "New Project dialog keeps its footer clean without a redundant post-create AI mode toggle",
  );
  assert.ok(
    settingsDialogMarkup.indexOf('id="settings-mode-library-group"') >
      settingsDialogMarkup.indexOf('id="settings-canvas-theme-group"') &&
      settingsDialogMarkup.indexOf('id="settings-mode-library-group"') <
        settingsDialogMarkup.indexOf('data-settings-pane="mcp"'),
    "Settings Mode Library must live inside workspace pane cleanly after themes",
  );
  assert.ok(
    settingsDialogMarkup.indexOf('id="settings-app-update-group"') >
      settingsDialogMarkup.indexOf('data-settings-pane="about"') &&
      settingsDialogMarkup.indexOf('id="settings-open-onboarding-btn"') >
        settingsDialogMarkup.indexOf('data-settings-pane="about"'),
    "Software updater and onboarding entry live inside the About settings pane",
  );

  const { AGENT_SLASH_COMMANDS } = await import("./workbench/agent/agentTypes.ts");
  const modeCmd = AGENT_SLASH_COMMANDS.find((c) => c.id === "mode");
  assert.ok(modeCmd, "/mode command must be registered");
  assert.equal(modeCmd.skill, "mode_design");
  assert.ok(modeCmd.aliases.includes("场景"));
  assert.ok(modeCmd.aliases.includes("mode"));

  const { buildModeDesignSkillPrompt } = await import("./workbench/agent/agentOnboardingModel.ts");
  const zhPrompt = buildModeDesignSkillPrompt({
    projectName: "Demo",
    activeModeId: "decision_os",
    unclassifiedKinds: [{ kind: "痛点2", count: 3 }],
    lang: "zh",
  });
  assert.ok(zhPrompt.includes("```keystave-mode"));
  assert.ok(zhPrompt.includes("[痛点2]"));
  assert.ok(zhPrompt.includes("最多 3 个简短问题"));
  assert.ok(zhPrompt.includes("decision_os"));
  assert.ok(zhPrompt.includes("kinds:"));

  const piRuntimeSrc = readFileSync(new URL("./piAgentRuntime.ts", import.meta.url), "utf8");
  assert.ok(piRuntimeSrc.includes("```keystave-mode"));
  const agentRenderSrc = readFileSync(new URL("./workbench/agent/agentRender.ts", import.meta.url), "utf8");
  assert.equal(
    agentRenderSrc.match(/data-suggest="skill:mode_design"/g)?.length,
    2,
    "imported_sources and empty_kickoff onboarding states both render the custom mode starter chip",
  );

  const { STANDARD_NODE_CLASSES, resolveKindFromModeSchema } = await import("./modeCatalog.ts");
  const expectedShapes = new Map([
    ["evidence", "fact_ashlar"],
    ["claim", "note_prism"],
    ["question", "idea_capsule"],
    ["option", "option_frame"],
    ["decision", "decision_stave"],
    ["outcome", "outcome_plinth"],
    ["goal", "goal_beacon"],
    ["principle", "principle_keystone"],
  ]);
  const bareSchema = {
    schema: 1,
    id: "bare",
    name: { zh: "Bare", en: "Bare" },
    description: { zh: "Bare", en: "Bare" },
    entity_label: { zh: "Entity", en: "Entity" },
    classes: [...STANDARD_NODE_CLASSES],
    kinds: {},
  };
  for (const cls of STANDARD_NODE_CLASSES) {
    assert.equal(resolveKindFromModeSchema(cls, bareSchema).meshShape, expectedShapes.get(cls));
  }
  assert.equal(
    resolveKindFromModeSchema("custom_unknown_xyz", bareSchema).meshShape,
    "unclassified_wire",
  );
});

test("WORKBENCH_IPC_COMMANDS stays in exact 1:1 parity with Rust dispatch_ipc_inner and buildMoveSourceEntryPayload formats canonical paths", () => {
  const libRsPath = new URL("../src-tauri/src/lib.rs", import.meta.url);
  const libRs = readFileSync(libRsPath, "utf8");
  const innerStart = libRs.indexOf("fn dispatch_ipc_inner(");
  assert.ok(innerStart >= 0, "dispatch_ipc_inner must exist in src-tauri/src/lib.rs");
  const matchStart = libRs.indexOf("match command {", innerStart);
  assert.ok(matchStart > innerStart, "match command block must exist in dispatch_ipc_inner");
  const matchEnd = libRs.indexOf('other => bail!("Unknown IPC command:', matchStart);
  assert.ok(matchEnd > matchStart, "fallback match arm must close dispatch_ipc_inner");
  const matchBody = libRs.slice(matchStart, matchEnd);

  const rustCommands: string[] = [];
  for (const line of matchBody.split("\n")) {
    const m = /^ {12}"([a-z_0-9]+)"\s*=>/.exec(line);
    if (m) rustCommands.push(m[1]);
  }

  assert.equal(rustCommands.length, 70, "expected all 70 Rust IPC commands");
  assert.equal(new Set(rustCommands).size, rustCommands.length, "Rust IPC commands must be unique");
  assert.equal(
    new Set(WORKBENCH_IPC_COMMANDS).size,
    WORKBENCH_IPC_COMMANDS.length,
    "WORKBENCH_IPC_COMMANDS must be unique",
  );
  assert.deepEqual([...WORKBENCH_IPC_COMMANDS].sort(), [...rustCommands].sort());

  assert.deepEqual(
    buildMoveSourceEntryPayload("sources/research/notes.md", "research", "renamed.md"),
    { from_rel: "sources/research/notes.md", to_rel: "sources/research/renamed.md" },
  );
  assert.deepEqual(
    buildMoveSourceEntryPayload("sources/research/notes.md", "", "top.md"),
    { from_rel: "sources/research/notes.md", to_rel: "sources/top.md" },
  );
  assert.deepEqual(buildMoveSourceEntryPayload("sources/literature/", "archive"), {
    from_rel: "sources/literature",
    to_rel: "sources/archive/literature",
  });
  assert.deepEqual(buildMoveSourceEntryPayload("sources/archive/notes.md", ""), {
    from_rel: "sources/archive/notes.md",
    to_rel: "sources/notes.md",
  });
});

test("listenHostRevisionsChanged and syncSnapshotOnHostRevisions skip redundant polls and fetch on revision bumps", async () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevSnap = wb.SNAP;
  const prevSynced = wb.lastSyncedRevisions;
  const prevOnSnapshotApplied = hooks.onSnapshotApplied;

  const initialRev = { scene: 10, files: 4, mutations: 2, config: 1, tray: 1 };
  const bumpedRev = { scene: 11, files: 4, mutations: 2, config: 1, tray: 1 };
  const fakeSnapshot = {
    active_project_id: "p",
    projects: [],
    active_dimension: "2d",
    active_theme_id: "studio",
    active_branch_id: "main",
    show_what_if_overlay: true,
    scrubber_timestamp: null,
    highlighted_entity: null,
    active_file_path: "cases/a.md",
    active_file_content: "",
    vault_files: [],
    entity_names: [],
    overview: {
      total_cases: 0,
      active_nodes: 0,
      falsified_nodes: 0,
      stale_nodes: 0,
      principles: 0,
      source_files: 0,
      unclassified_kinds: [],
      entities: [],
      recent_mutations: [],
      what_if_branches: [],
      what_if_details: [],
    },
    revisions: bumpedRev,
    scene: { nodes: [], edges: [] },
  } as unknown as typeof wb.SNAP;

  const invoked: string[] = [];
  const listeners = new Map<string, (ev: { payload: unknown }) => void>();

  (globalThis as { window?: unknown }).window = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    __TAURI__: {
      core: {
        invoke: async (_tauriCmd: string, args: { command: string }) => {
          invoked.push(args.command);
          return fakeSnapshot;
        },
      },
      event: {
        listen: async (eventName: string, cb: (ev: { payload: unknown }) => void) => {
          listeners.set(eventName, cb);
          return () => {
            listeners.delete(eventName);
          };
        },
      },
    },
  };

  wb.SNAP = { ...(fakeSnapshot as object), revisions: initialRev } as typeof wb.SNAP;
  wb.lastSyncedRevisions = { ...initialRev };
  hooks.onSnapshotApplied = () => {};

  try {
    const unchanged = await syncSnapshotOnHostRevisions(initialRev);
    assert.equal(unchanged.changed, false);
    assert.deepEqual(invoked, []);

    const receivedEvents: unknown[] = [];
    const unlisten = await listenHostRevisionsChanged((rev) => {
      receivedEvents.push(rev);
    });
    assert.equal(typeof unlisten, "function");
    assert.ok(listeners.has(HOST_REVISIONS_CHANGED_EVENT));

    listeners.get(HOST_REVISIONS_CHANGED_EVENT)?.({ payload: bumpedRev });
    assert.deepEqual(receivedEvents, [bumpedRev]);

    const updated = await syncSnapshotOnHostRevisions(bumpedRev);
    assert.equal(updated.changed, true);
    assert.deepEqual(invoked, ["snapshot_state"]);
    assert.deepEqual(wb.lastSyncedRevisions, bumpedRev);

    unlisten?.();
    assert.equal(listeners.has(HOST_REVISIONS_CHANGED_EVENT), false);
  } finally {
    hooks.onSnapshotApplied = prevOnSnapshotApplied;
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
    wb.SNAP = prevSnap;
    wb.lastSyncedRevisions = prevSynced;
  }
});

test("WorkbenchState partitions every field into exactly one domain view with live two-way binding", () => {
  const fresh = new WorkbenchState();
  const ownKeys = Object.keys(fresh).sort();
  const domainNames = Object.keys(WORKBENCH_STATE_DOMAIN_KEYS) as Array<
    keyof typeof WORKBENCH_STATE_DOMAIN_KEYS
  >;
  const seen = new Map<string, string>();
  const duplicates: string[] = [];

  for (const domain of domainNames) {
    for (const key of WORKBENCH_STATE_DOMAIN_KEYS[domain]) {
      const prev = seen.get(key);
      if (prev) {
        duplicates.push(`${key} (${prev} & ${domain})`);
      }
      seen.set(key, domain);
    }
  }

  assert.deepEqual(duplicates, [], "no WorkbenchState field may belong to multiple domains");
  const missing = ownKeys.filter((k) => !seen.has(k));
  const stale = [...seen.keys()].filter((k) => !ownKeys.includes(k));
  assert.deepEqual(missing, [], "every WorkbenchState field must belong to a domain");
  assert.deepEqual(stale, [], "WORKBENCH_STATE_DOMAIN_KEYS must not contain stale keys");
  assert.equal(seen.size, ownKeys.length);

  // Domain views are cached, enumerable over their domain's keys, and share live state two-ways.
  assert.equal(fresh.host, fresh.host);
  assert.deepEqual(Object.keys(fresh.host), [...WORKBENCH_STATE_DOMAIN_KEYS.host]);
  assert.deepEqual(Object.keys(fresh.editor), [...WORKBENCH_STATE_DOMAIN_KEYS.editor]);
  assert.deepEqual(Object.keys(fresh.canvasFrame), [...WORKBENCH_STATE_DOMAIN_KEYS.canvasFrame]);
  assert.deepEqual(Object.keys(fresh.hudUi), [...WORKBENCH_STATE_DOMAIN_KEYS.hudUi]);
  assert.deepEqual(Object.keys(fresh.agent), [...WORKBENCH_STATE_DOMAIN_KEYS.agent]);
  assert.deepEqual(Object.keys(fresh).sort(), ownKeys);

  fresh.canvasFrame.hoveredNodeId = "#n-1";
  assert.equal(fresh.hoveredNodeId, "#n-1");
  resetCanvasFrameHoverState(fresh.canvasFrame);
  assert.equal(fresh.hoveredNodeId, null);

  fresh.editor.lastLoadedFullContent = "hello";
  assert.equal(fresh.lastLoadedFullContent, "hello");
  resetEditorDocumentState(fresh.editor);
  assert.equal(fresh.lastLoadedFullContent, "");

  fresh.hudUi.sidebarWidth = 360;
  assert.equal(fresh.sidebarWidth, 360);
  fresh.host.createProjFieldsManuallyEdited = true;
  assert.equal(fresh.createProjFieldsManuallyEdited, true);
  fresh.agent.agentUnreadActivity = 3;
  assert.equal(fresh.agentUnreadActivity, 3);
});

test("first-run guided Agent setup fullscreen page contracts hold across island markup, CSS, and pure model", async () => {
  assert.ok(
    !INDEX_HTML.includes('id="ks-first-run-onboarding"'),
    "Single markup source (PIT-02): #ks-first-run-onboarding lives only in FirstRunOnboardingIsland.tsx",
  );
  const onboardingIslandMarkup = readFileSync(
    new URL("./workbench/ui/FirstRunOnboardingIsland.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(onboardingIslandMarkup.includes('id="ks-first-run-onboarding"'));
  assert.ok(onboardingIslandMarkup.includes('data-onboarding-layout="fullscreen-editorial"'));
  assert.ok(onboardingIslandMarkup.includes('id="onboarding-skip-btn"'));
  assert.ok(onboardingIslandMarkup.includes('id="onboarding-step1-skip-btn"'));
  assert.ok(onboardingIslandMarkup.includes('id="onboarding-step2-skip-btn"'));
  assert.ok(onboardingIslandMarkup.includes('id="onboarding-visual-stage"'));
  assert.ok(onboardingIslandMarkup.includes('id="onboarding-apikey-toggle-btn"'));
  const workspaceOverlaysForOnb = readFileSync(
    new URL("./workbench/ui/WorkspaceOverlaysIsland.tsx", import.meta.url),
    "utf8",
  );
  assert.equal(INDEX_HTML.includes('id="empty-workspace-agent-setup-btn"'), false);
  assert.ok(workspaceOverlaysForOnb.includes('id="empty-workspace-agent-setup-btn"'));
  const settingsDialogForOnboarding = readFileSync(
    new URL("./workbench/ui/SettingsDialog.tsx", import.meta.url),
    "utf8",
  );
  assert.equal(INDEX_HTML.includes('id="settings-open-onboarding-btn"'), false);
  assert.ok(settingsDialogForOnboarding.includes('id="settings-open-onboarding-btn"'));
  assert.ok(onboardingIslandMarkup.includes('data-onboarding-copy-mcp="true"'));
  assert.equal(
    onboardingIslandMarkup.includes("ks-onb-sheet"),
    false,
    "fullscreen onboarding uses a frameless split stage, not a modal sheet card",
  );
  const launchpadForOnboarding = readFileSync(
    new URL("./workbench/ui/AgentLaunchpadIsland.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(
    launchpadForOnboarding.includes("MCP_CLIENT_SPECS.map") &&
      launchpadForOnboarding.includes("data-copy-mcp={tab.kind}"),
    "onboarding overlay must not alter the Launchpad's MCP copy trigger",
  );
  const onboardingCss = readFileSync(new URL("./styles/onboarding.css", import.meta.url), "utf8");
  assert.ok(onboardingCss.includes(".ks-onb-aside"));
  assert.ok(onboardingCss.includes(".ks-onb-workspace"));
  assert.ok(onboardingCss.includes(".ks-onb-progress-fill"));
  assert.ok(onboardingCss.includes(".ks-onb-step-slider"));
  assert.doesNotMatch(
    onboardingCss,
    /gradient\(|border-left\s*:/i,
    "onboarding styles follow zero-gradient and zero-left-border rules",
  );

  const { shouldAutoOpenFirstRunOnboarding } = await import("./browserEntry.ts");
  assert.equal(
    shouldAutoOpenFirstRunOnboarding({
      snap: {
        has_active_project: false,
        projects: [],
        byok: { effective_config: { enabled: false }, byok_configured: false },
        system_tray: {
          tray_icon_visible: false,
          runtime_mode: "workbench",
          window_visible: true,
          gpu_rendering_suspended: false,
          builtin_mcp_active: true,
          builtin_mcp_stdio_cmd: "keystave mcp",
          builtin_mcp_http_endpoint: "http://127.0.0.1:4319/api/mcp",
          mcp_call_count: 0,
          last_mcp_tool: null,
          last_mcp_agent: null,
        },
      },
      persisted: null,
      alreadyEvaluated: false,
    }),
    true,
  );
  assert.equal(
    shouldAutoOpenFirstRunOnboarding({
      snap: {
        has_active_project: false,
        projects: [],
        byok: { effective_config: { enabled: false }, byok_configured: false },
      },
      persisted: { status: "skipped", updatedAt: 1234 },
      alreadyEvaluated: false,
    }),
    false,
  );
});

test("Entity avatar follow-through: detail card peek/inspect chips, CM6 completion & token extraction, and AI assistant refs", async () => {
  const {
    extractEntityNameFromToken,
    renderEntityAvatarDataUri,
    resolveEntityAvatarChoice,
  } = await import("./entityAvatar.ts");
  const {
    DETAIL_CARD_WIDTH,
    layoutNodeDetailCard,
  } = await import("./workbench/canvas/detailCard/detailCardLayout.ts");
  const { DETAIL_CARD_MIN_FONT_PX } = await import(
    "./workbench/canvas/detailCard/detailCardTokens.ts"
  );
  const { drawNodeDetailCardContent } = await import("./workbench/canvas/detailCard/detailCardRenderer.ts");
  const {
    linkifyAgentRefs,
    renderChipButtons,
    renderContextChipHtml,
  } = await import("./workbench/agent/agentRender.ts");
  const {
    resetEntityAvatarStoreForTest,
    setEntityAvatarSelection,
  } = await import("./workbench/sidebar/entityAvatarStore.ts");
  const { wb } = await import("./workbench/core/state.ts");

  assert.equal(extractEntityNameFromToken("@Elena"), "Elena");
  assert.equal(extractEntityNameFromToken("@[New York]"), "New York");
  assert.equal(extractEntityNameFromToken("@@R&D"), "R&D");

  // CM6 @ completion sets `entityName` only for entities, never for @today or @source:
  const completions = resolveKeystaveEditorCompletions({
    linePrefix: "  - @",
    lang: "zh",
    entities: ["Elena", "New York"],
    today: "2026-06-01",
  });
  const todayItem = completions.find((c) => c.label === "@2026-06-01");
  const sourceItem = completions.find((c) => c.label === "@source:");
  const elenaItem = completions.find((c) => c.label === "@Elena");
  const nyItem = completions.find((c) => c.label === "@[New York]");
  assert.equal(todayItem?.entityName, undefined);
  assert.equal(sourceItem?.entityName, undefined);
  assert.equal(elenaItem?.entityName, "Elena");
  assert.equal(nyItem?.entityName, "New York");

  // Detail card peek avatars (capped at 2) and inspect interactive entity chips (capped at 6 + overflow)
  const measure = (text: string, font: string) => {
    const px = Number(font.match(/(\d+(?:\.\d+)?)px/)?.[1] ?? 12);
    return text.length * px * 0.56;
  };
  const manyEntities = ["Alice", "Bob", "Carol", "Dave", "Eve", "Frank", "Grace", "Heidi"];
  const { resolveCardWhatIfAction } = await import(
    "./workbench/canvas/detailCard/detailCardModel.ts"
  );
  const cardModel: import("./workbench/canvas/detailCard/detailCardModel.ts").NodeDetailCardModel = {
    cleanId: "n-ent",
    idLabel: "#n-ent",
    branchId: "main",
    caseId: "c-ent",
    lineNumber: 12,
    typeLabel: "事实",
    statusLabel: "有效",
    statusTone: "default",
    dateLabel: "2026-06-01",
    recordedLabel: null,
    invalidatedLabel: null,
    locationLabel: "c-ent.md · L12",
    branchBadge: null,
    pivotCount: 0,
    pivotBranches: [],
    activeSimBranchId: null,
    activeSimBranchTitle: null,
    badges: [],
    content: "Entity heavy node for layout verification.",
    isContentMuted: false,
    relations: {
      upstream: [],
      downstream: [],
      upstreamTotal: 0,
      downstreamTotal: 0,
      hiddenUpstream: [],
      hiddenDownstream: [],
      falsifiedBy: null,
    },
    entities: manyEntities,
    sources: [],
    whatIf: resolveCardWhatIfAction({
      cleanId: "n-ent",
      nodeBranchId: "main",
      pivotBranches: [],
      activeSimBranchId: null,
    }),
    pluginActions: [],
  };
  const layout = layoutNodeDetailCard(cardModel, measure);
  assert.ok(layout.peekMeta, "peekMeta renders when entities are present");
  assert.equal(layout.peekMeta!.entityAvatars.length, 2, "peek meta row caps compact avatars at 2");
  assert.equal(layout.peekMeta!.entityAvatars[0]?.entityName, "Alice");
  assert.equal(layout.peekMeta!.entityAvatars[1]?.entityName, "Bob");
  const contextSection = layout.sections.find((s) => s.id === "context");
  const entityRow = contextSection?.rows.find((r) => (r.entityChips?.length ?? 0) > 0);
  assert.ok(entityRow, "inspect context section emits interactive entity chip row");
  assert.ok(
    (entityRow!.entityChips?.length ?? 0) >= 1 && (entityRow!.entityChips?.length ?? 0) <= 6,
    "inspect entity chips fit within 1..6 chips",
  );
  assert.ok(entityRow!.entityOverflow, "8 entities produce a +N overflow badge with tooltip");
  assert.ok(entityRow!.entityOverflow!.tooltip.includes("@Heidi"));
  for (const chip of entityRow!.entityChips!) {
    const px = Number(chip.label.font.match(/(\d+(?:\.\d+)?)px/)?.[1] ?? 0);
    assert.ok(px >= DETAIL_CARD_MIN_FONT_PX, "entity chip font respects DETAIL_CARD_MIN_FONT_PX");
    assert.ok(
      chip.x >= layout.padX - 0.01 && chip.x + chip.w <= DETAIL_CARD_WIDTH - layout.padX + 0.01,
      "entity chip stays strictly inside card inner width",
    );
  }

  // Drawing inspect detail card publishes WorldCardEntityHitBox entries
  const entityHits: import("./workbench/canvas/canvasTypes.ts").WorldCardEntityHitBox[] = [];
  const noopCtx = new Proxy(
    { globalAlpha: 1 },
    {
      get(target, prop) {
        if (prop === "globalAlpha") return target.globalAlpha;
        if (prop === "measureText") return (text: string) => ({ width: measure(text, "500 12px x") });
        return () => {};
      },
      set(target, prop, value) {
        if (prop === "globalAlpha") target.globalAlpha = value;
        return true;
      },
    },
  ) as unknown as CanvasRenderingContext2D;
  drawNodeDetailCardContent(
    noopCtx,
    { model: cardModel, layout },
    {
      left: 0,
      top: 0,
      alpha: 1,
      inspectMix: 1,
      accent: "#38BDF8",
      hits: {
        originX: 50,
        originY: 60,
        scale: 1,
        isInteractive: true,
        sources: [],
        relations: [],
        entities: entityHits,
        whatIf: [],
        plugins: [],
        tooltips: [],
      },
    },
  );
  assert.equal(entityHits.length, entityRow!.entityChips!.length);
  assert.equal(entityHits[0]?.entity_name, "Alice");

  // AI assistant refs, context chip HTML, and highlight_entity follow-up chips follow entityAvatarStore
  const prevSnap = wb.SNAP;
  resetEntityAvatarStoreForTest();
  try {
    wb.SNAP = { active_project_id: "proj-ai-avatar", scene: { nodes: [] } } as any;
    setEntityAvatarSelection("proj-ai-avatar", "R&D", {
      styleId: "voxel-bot",
      presetSeed: "ks-preset-02",
    });
    const expectedChoice = resolveEntityAvatarChoice("R&D", {
      styleId: "voxel-bot",
      presetSeed: "ks-preset-02",
    });
    const expectedUri = renderEntityAvatarDataUri("R&D", 14, {
      styleId: "voxel-bot",
      presetSeed: "ks-preset-02",
    });

    const linked = linkifyAgentRefs("Plain @Alice stays text, bold <strong>@R&amp;D</strong> links.");
    assert.ok(linked.includes("Plain @Alice stays text"), "plain unbolded @mention stays plain text");
    assert.ok(linked.includes('data-ref-entity="R&amp;D"'), "entity attribute is unescaped once then re-escaped");
    assert.ok(linked.includes(`data-avatar-style="dicebear-${expectedChoice.styleId}"`));
    assert.ok(linked.includes(`src="${expectedUri}"`));

    const ctxHtml = renderContextChipHtml({
      key: "entity:R&D",
      kind: "entity",
      value: "R&D",
      label: "@R&D",
      pinned: true,
      removable: false,
    });
    assert.ok(ctxHtml.includes("ks-entity-avatar-chip") && ctxHtml.includes(`src="${expectedUri}"`));

    const followupHtml = renderChipButtons([
      { kind: "highlight_entity", value: "@R&D", label: "聚焦 @R&D" },
    ]);
    assert.ok(
      followupHtml.includes("ks-entity-avatar-chip") && followupHtml.includes(`src="${expectedUri}"`),
      "highlight_entity follow-up chip renders custom entity avatar",
    );
  } finally {
    wb.SNAP = prevSnap;
    resetEntityAvatarStoreForTest();
  }
});

test("focusEntityThreadOnCanvas centers on all entity_ribbons nodes (even when AST stripped leading @entity) and ignores unpinned sidebar hover-peek width", async () => {
  const {
    focusEntityThreadOnCanvas,
    setHeadlessTestSnapshot,
    resolveEntitySpotlightNodeIds,
  } = await import("./index.ts");
  const { leftSidebarVisibleWidth } = await import("./workbench/drawer/drawerMetrics.ts");
  const { collectDeterministicSceneWorldGeometry } = await import("./workbench/canvas/sceneBounds.ts");
  const { wb } = await import("./workbench/core/state.ts");

  const snap = {
    active_project_id: "proj-entity-center",
    projects: [{ project_id: "proj-entity-center", name: "Center", mode: "decision_os", case_count: 3 }],
    active_dimension: "2d" as const,
    active_theme_id: "cosmos",
    active_branch_id: "main",
    show_what_if_overlay: false,
    scrubber_timestamp: null,
    highlighted_entity: "Al",
    active_file_path: "cases/c1.md",
    active_file_content: "",
    vault_files: [
      { id: "c1", rel_path: "cases/c1.md", title: "Case 1", kind: "case" },
      { id: "c2", rel_path: "cases/c2.md", title: "Case 2", kind: "case" },
      { id: "c3", rel_path: "cases/c3.md", title: "Case 3", kind: "case" },
    ],
    entity_names: ["Al"],
    overview: {
      total_cases: 3,
      active_nodes: 3,
      falsified_nodes: 0,
      stale_nodes: 0,
      total_edges: 0,
      total_principles: 0,
      branches: ["main"],
      recent_mutations: [],
    },
    scene: {
      nodes: [
        // Leading `@Al` stripped from content by Rust AST — linked purely via `entity_ribbons`
        {
          node_id: "#a-1",
          branch_id: "main",
          case_id: "c1",
          track: "core",
          rank: 1,
          kind: "fact",
          class: "evidence",
          status: "active",
          mesh_shape: "cube",
          event_time: "2026-06-01",
          recorded_at: "2026-06-01",
          invalidated_at: null,
          content: "Completed architecture review",
          line_number: 5,
          pos_2d: { x: 0, y: 0, z: 0 },
          pos_2_5d: { x: 0, y: 0, z: 0 },
          pos_3d: { x: 0, y: 0, z: 0 },
        },
        {
          node_id: "#a-2",
          branch_id: "main",
          case_id: "c2",
          track: "core",
          rank: 2,
          kind: "decision",
          class: "decision",
          status: "active",
          mesh_shape: "cube",
          event_time: "2026-06-02",
          recorded_at: "2026-06-02",
          invalidated_at: null,
          content: "Approved rollout schedule",
          line_number: 6,
          pos_2d: { x: 400, y: 0, z: 0 },
          pos_2_5d: { x: 400, y: 0, z: 0 },
          pos_3d: { x: 400, y: 0, z: 0 },
        },
        // Unrelated node whose plain prose contains substring "Al" ("Algorithm") without `@Al`
        {
          node_id: "#u-9",
          branch_id: "main",
          case_id: "c3",
          track: "core",
          rank: 1,
          kind: "fact",
          class: "evidence",
          status: "active",
          mesh_shape: "cube",
          event_time: "2026-06-03",
          recorded_at: "2026-06-03",
          invalidated_at: null,
          content: "Algorithm benchmark passed without mentioning the entity",
          line_number: 7,
          pos_2d: { x: 1800, y: 0, z: 0 },
          pos_2_5d: { x: 1800, y: 0, z: 0 },
          pos_3d: { x: 1800, y: 0, z: 0 },
        },
      ],
      edges: [],
      entity_ribbons: {
        Al: { entity_name: "Al", node_ids: ["#a-1", "#a-2"] },
      },
    },
  } as any;

  const prevSnap = wb.SNAP;
  const prevPinned = wb.sidebarPinnedOpen;
  const prevHover = wb.sidebarHoverOpen;
  const prevWidth = wb.sidebarWidth;
  try {
    setHeadlessTestSnapshot(snap, {
      sidebarExpanded: false,
      sidebarWidth: 248,
      drawerExpanded: false,
      bottomDockOpen: false,
      viewMode: "2d",
      canvasScopeMode: "project",
    });

    // Spotlight IDs include both AST ribbon nodes and exclude plain-substring "Algorithm"
    const ids = resolveEntitySpotlightNodeIds("Al");
    assert.deepEqual(Array.from(ids ?? []).sort(), ["a-1", "a-2"]);

    // Collapsed sidebar with transient hover-peek (`sidebarHoverOpen = true`) must NOT reserve left inset
    wb.sidebarPinnedOpen = false;
    wb.sidebarHoverOpen = true;
    wb.sidebarWidth = 248;
    assert.equal(leftSidebarVisibleWidth(1280), 0, "transient hover-peek does not shift canvas center");

    const geom = collectDeterministicSceneWorldGeometry({ mode: "2d" })!;
    const a1 = geom.nodes.find((n) => n.cleanId === "a-1")!;
    const a2 = geom.nodes.find((n) => n.cleanId === "a-2")!;
    const unionCenterX =
      (Math.min(a1.projectedBounds.minX, a2.projectedBounds.minX) +
        Math.max(a1.projectedBounds.maxX, a2.projectedBounds.maxX)) *
      0.5;
    const unionCenterY =
      (Math.min(a1.projectedBounds.minY, a2.projectedBounds.minY) +
        Math.max(a1.projectedBounds.maxY, a2.projectedBounds.maxY)) *
      0.5;

    const unpinnedCam = focusEntityThreadOnCanvas("Al", {
      overrideStageWidth: 1280,
      overrideViewportH: 800,
      bottomDockOpen: false,
    });
    assert.ok(unpinnedCam, "frames ribbon-only nodes even when content lacks literal entity name");
    const unpinnedScreenX = unionCenterX * unpinnedCam!.targetZoom + unpinnedCam!.targetPanX;
    const unpinnedScreenY = unionCenterY * unpinnedCam!.targetZoom + unpinnedCam!.targetPanY;
    assert.ok(
      Math.abs(unpinnedScreenX - 640) <= 1,
      `unpinned hover-peek centers on full canvas midpoint 640, got ${unpinnedScreenX}`,
    );
    assert.ok(
      Math.abs(unpinnedScreenY - 400) <= 1,
      `centers vertically at 400, got ${unpinnedScreenY}`,
    );

    // Pinned sidebar (`sidebarPinnedOpen = true`) DOES reserve 248px left inset -> midpoint = 248 + (1280-248)/2 = 764
    wb.sidebarPinnedOpen = true;
    wb.sidebarHoverOpen = false;
    assert.equal(leftSidebarVisibleWidth(1280), 248);
    const pinnedCam = focusEntityThreadOnCanvas("Al", {
      overrideStageWidth: 1280,
      overrideViewportH: 800,
      bottomDockOpen: false,
    });
    assert.ok(pinnedCam);
    const pinnedScreenX = unionCenterX * pinnedCam!.targetZoom + pinnedCam!.targetPanX;
    assert.ok(
      Math.abs(pinnedScreenX - 764) <= 1,
      `pinned sidebar centers on unobstructed midpoint 764, got ${pinnedScreenX}`,
    );
  } finally {
    wb.sidebarPinnedOpen = prevPinned;
    wb.sidebarHoverOpen = prevHover;
    wb.sidebarWidth = prevWidth;
    setHeadlessTestSnapshot(prevSnap as any);
  }
});

test("sidebar entity items (.entity-chip) stay flat and frameless at rest with clear active elevation", () => {
  const sidebarCss = readFileSync(new URL("./styles/sidebar.css", import.meta.url), "utf8");
  const entitySectionStart = sidebarCss.indexOf("/* ── Entity Threads Panel inside Left Sidebar");
  const entitySectionEnd = sidebarCss.indexOf("/* ── Built-in Entity Avatar Picker Dialog");
  assert.ok(entitySectionStart >= 0 && entitySectionEnd > entitySectionStart);
  const entityCss = sidebarCss.slice(entitySectionStart, entitySectionEnd);

  const restMatch = entityCss.match(/\.entity-chip\s*\{([^}]+)\}/);
  assert.ok(restMatch, "found resting .entity-chip rule");
  assert.match(restMatch![1], /background:\s*transparent;/, "resting entity row has no card fill");
  assert.match(
    restMatch![1],
    /border:\s*1px solid transparent;/,
    "resting entity row uses transparent 4-sided 1px frame",
  );

  const hoverMatch = entityCss.match(/\.entity-chip:hover\s*\{([^}]+)\}/);
  assert.ok(hoverMatch, "found hover .entity-chip rule");
  assert.match(hoverMatch![1], /background:\s*var\(--bg-hover\);/);

  const activeMatch = entityCss.match(/\.entity-chip\.active\s*\{([^}]+)\}/);
  assert.ok(activeMatch, "found active .entity-chip rule");
  assert.match(activeMatch![1], /background:\s*#181820;/, "active entity row elevates clearly above hover");
  assert.match(activeMatch![1], /border-color:\s*rgba\(255,\s*255,\s*255,\s*0\.16\);/);

  const countMatch = entityCss.match(/\.entity-chip-count\s*\{([^}]+)\}/);
  assert.ok(countMatch, "found .entity-chip-count rule");
  assert.match(countMatch![1], /background:\s*transparent;/, "plain entity count drops nested box fill");
  assert.match(countMatch![1], /border:\s*1px solid transparent;/, "keeps border box for toned plugin counts");

  const nameMatch = entityCss.match(/\.entity-chip-name\s*\{([^}]+)\}/);
  assert.ok(nameMatch, "found .entity-chip-name rule");
  assert.match(nameMatch![1], /overflow:\s*visible;/, "entity name wrapper lets avatar ring/scale breathe");
  assert.doesNotMatch(nameMatch![1], /overflow:\s*hidden;/, "entity name wrapper must not clip avatar hover ring");

  const labelMatch = entityCss.match(/\.entity-chip-label\s*\{([^}]+)\}/);
  assert.ok(labelMatch, "found .entity-chip-label rule");
  assert.match(labelMatch![1], /overflow:\s*hidden;/, "entity label retains overflow ellipsis clipping");
  assert.match(labelMatch![1], /text-overflow:\s*ellipsis;/);

  const avatarMatch = entityCss.match(/\.ks-entity-avatar\s*\{([^}]+)\}/);
  assert.ok(avatarMatch, "found .ks-entity-avatar rule");
  assert.match(avatarMatch![1], /background:\s*transparent;/, "entity avatar drops dark box background");
  assert.match(
    avatarMatch![1],
    /box-shadow:\s*0 0 0 1px rgba\(250,\s*249,\s*245,\s*0\);/,
    "entity avatar keeps transparent non-inset shadow at rest for PIT-07 interpolation",
  );
  assert.doesNotMatch(avatarMatch![1], /\binset\b/i, "entity avatar avoids inset shadow at rest");

  assert.doesNotMatch(
    entityCss,
    /\.entity-chip:hover\s+\.ks-entity-avatar\b/,
    "hovering entity row keeps avatar crisp without row-level scaling",
  );

  const triggerHoverMatch = entityCss.match(
    /\.entity-chip\s+\.ks-entity-avatar-trigger:hover,\s*\.entity-chip\s+\.ks-entity-avatar-trigger:focus-visible\s*\{([^}]+)\}/,
  );
  assert.ok(triggerHoverMatch, "found .ks-entity-avatar-trigger hover/focus-visible rule");
  assert.match(
    triggerHoverMatch![1],
    /box-shadow:\s*0 0 0 1px rgba\(250,\s*249,\s*245,\s*0\.28\);/,
    "avatar trigger hover uses matching non-inset outer ring",
  );
  assert.doesNotMatch(triggerHoverMatch![1], /\binset\b/i, "avatar trigger hover ring is non-inset");

  const avatarSvgMatch = entityCss.match(/\.ks-entity-avatar-svg\s*\{([^}]+)\}/);
  assert.ok(avatarSvgMatch, "found .ks-entity-avatar-svg rule");
  assert.match(avatarSvgMatch![1], /border-radius:\s*inherit;/, "avatar img inherits rounded corners during scale");

  assert.doesNotMatch(entityCss, /border-left\s*:/i, "no left-edge highlight bar on entity items");
});

test("Editorial Obsidian rest/hover/active and cool-surface invariants across all 9 refactored panels", () => {
  const sidebarCss = readFileSync(new URL("./styles/sidebar.css", import.meta.url), "utf8");
  const overviewCss = readFileSync(new URL("./styles/overview-and-hud.css", import.meta.url), "utf8");
  const modalsCss = readFileSync(new URL("./styles/modals-and-plugins.css", import.meta.url), "utf8");
  const drawerCss = readFileSync(new URL("./styles/drawer-editor.css", import.meta.url), "utf8");
  const settingsCss = readFileSync(new URL("./styles/settings.css", import.meta.url), "utf8");

  const ruleBody = (css: string, selectorRegex: RegExp, label: string): string => {
    const m = css.match(selectorRegex);
    assert.ok(m, `found CSS rule for ${label}`);
    return m![1];
  };

  // 1. Sidebar chronicle node items (.chronicle-node-item & .chronicle-doc-pill)
  const chronicleRest = ruleBody(sidebarCss, /\.chronicle-node-item\s*\{([^}]+)\}/, ".chronicle-node-item");
  assert.match(chronicleRest, /background:\s*transparent;/);
  assert.match(chronicleRest, /border:\s*1px solid transparent;/);
  const chronicleHover = ruleBody(sidebarCss, /\.chronicle-node-item:hover\s*\{([^}]+)\}/, ".chronicle-node-item:hover");
  assert.match(chronicleHover, /background:\s*var\(--bg-hover\);/);
  assert.match(chronicleHover, /border-color:\s*var\(--border-hairline\);/);
  const chronicleActive = ruleBody(sidebarCss, /\.chronicle-node-item\.active\s*\{([^}]+)\}/, ".chronicle-node-item.active");
  assert.match(chronicleActive, /background:\s*#181820;/);
  assert.match(chronicleActive, /border-color:\s*rgba\(255,\s*255,\s*255,\s*0\.16\);/);
  const chroniclePill = ruleBody(sidebarCss, /\.chronicle-doc-pill\s*\{([^}]+)\}/, ".chronicle-doc-pill");
  assert.match(chroniclePill, /background:\s*transparent;/);
  assert.match(chroniclePill, /border:\s*none;/);

  // 2. Sidebar mutation cards (.mutation-card, .active-diff, .mut-undo-btn)
  const mutRest = ruleBody(sidebarCss, /\.mutation-card\s*\{([^}]+)\}/, ".mutation-card");
  assert.match(mutRest, /background:\s*transparent;/);
  assert.match(mutRest, /border:\s*1px solid transparent;/);
  const mutHover = ruleBody(sidebarCss, /\.mutation-card:hover\s*\{([^}]+)\}/, ".mutation-card:hover");
  assert.match(mutHover, /background:\s*var\(--bg-hover\);/);
  const mutActive = ruleBody(sidebarCss, /\.mutation-card\.active-diff\s*\{([^}]+)\}/, ".mutation-card.active-diff");
  assert.match(mutActive, /background:\s*#181820;/);
  assert.match(mutActive, /border-color:\s*rgba\(255,\s*255,\s*255,\s*0\.16\);/);
  const mutUndo = ruleBody(sidebarCss, /\.mut-undo-btn\s*\{([^}]+)\}/, ".mut-undo-btn");
  assert.match(mutUndo, /background:\s*transparent;/);
  assert.match(mutUndo, /border:\s*1px solid transparent;/);

  // 3. Removed legacy sidebar settings trigger and risk dock cards stay absent
  assert.equal(sidebarCss.includes(".sidebar-settings-trigger"), false);
  assert.equal(modalsCss.includes(".ks-risk-dock-node-card"), false);

  // 4. Plugin Risk Radar panels (filter count, audit card, rank item)
  const riskFilterCount = ruleBody(
    modalsCss,
    /\.ks-risk-filter-count\s*\{([^}]+)\}/,
    ".ks-risk-filter-count",
  );
  assert.match(riskFilterCount, /border-radius:\s*0;/);
  const riskFilterButton = ruleBody(
    modalsCss,
    /\.ks-risk-filter-btn\s*\{([^}]+)\}/,
    ".ks-risk-filter-btn",
  );
  assert.match(riskFilterButton, /height:\s*44px;/);
  assert.match(riskFilterButton, /min-height:\s*44px;/);
  assert.match(riskFilterButton, /max-height:\s*44px;/);
  assert.match(riskFilterButton, /border:\s*1px solid transparent;/);
  assert.match(riskFilterButton, /background:\s*transparent;/);
  const riskFilterGroup = ruleBody(
    modalsCss,
    /\.ks-plugin-dock-filter-group\s*\{([^}]+)\}/,
    ".ks-plugin-dock-filter-group",
  );
  assert.match(riskFilterGroup, /height:\s*52px;/);
  assert.match(riskFilterGroup, /min-height:\s*52px;/);
  assert.match(riskFilterGroup, /max-height:\s*52px;/);
  assert.match(riskFilterGroup, /padding:\s*4px;/);
  assert.match(riskFilterGroup, /align-items:\s*stretch;/);
  assert.match(riskFilterGroup, /gap:\s*3px;/);
  const riskFilterIcon = ruleBody(
    modalsCss,
    /\.ks-risk-filter-btn \.ks-icon\s*\{([^}]+)\}/,
    ".ks-risk-filter-btn .ks-icon",
  );
  assert.match(riskFilterIcon, /color:\s*var\(--risk-filter-icon,\s*var\(--text-secondary\)\);/);
  assert.match(riskFilterCount, /padding:\s*0;/);
  assert.match(riskFilterCount, /border:\s*0;/);
  assert.match(riskFilterCount, /background:\s*transparent;/);
  assert.match(riskFilterCount, /box-shadow:\s*none;/);
  assert.doesNotMatch(
    modalsCss.slice(modalsCss.indexOf(".ks-plugin-dock-bar"), modalsCss.indexOf(".ks-plugin-drawer-wrap")),
    /\.ks-risk-filter-slider\[data-tone|\.ks-risk-filter-btn\.active\[data-tone/,
    "Risk Radar filter tabs must keep active surfaces neutral and carry semantic color on icons",
  );
  const riskRadarSource = readFileSync(new URL("./plugins/riskRadarPlugin.ts", import.meta.url), "utf8");
  assert.match(
    riskRadarSource,
    /syncRiskFilterIndicator\(existingGroup\);/,
    "Risk Radar must reposition its slider in the same render pass as active-state updates",
  );
  assert.match(
    riskRadarSource,
    /riskFilterIndicator\.sync\(\{ instant: false, scrollIntoView: false \}\);/,
    "Risk Radar filter changes must keep the shared slider transition instead of waiting for MutationObserver",
  );
  const auditCard = ruleBody(modalsCss, /\.ks-plugin-audit-card\s*\{([^}]+)\}/, ".ks-plugin-audit-card");
  assert.match(auditCard, /background:\s*#0d0d12;/);
  assert.match(auditCard, /border:\s*1px solid #1e1e26;/);
  const rankItem = ruleBody(modalsCss, /\.ks-plugin-rank-item\s*\{([^}]+)\}/, ".ks-plugin-rank-item");
  assert.match(rankItem, /background:\s*transparent;/);
  assert.match(rankItem, /border:\s*1px solid transparent;/);
  const rankSelected = ruleBody(
    modalsCss,
    /\.ks-plugin-rank-item\.selected\s*\{([^}]+)\}/,
    ".ks-plugin-rank-item.selected",
  );
  assert.match(rankSelected, /background:\s*#15151d;/);
  assert.match(rankSelected, /border-color:\s*rgba\(255,\s*255,\s*255,\s*0\.075\);/);
  assert.doesNotMatch(rankSelected, /box-shadow:/);
  const rankExpanded = ruleBody(
    modalsCss,
    /\.ks-plugin-rank-item\.expanded\s*\{([^}]+)\}/,
    ".ks-plugin-rank-item.expanded",
  );
  assert.match(rankExpanded, /border-color:\s*rgba\(255,\s*255,\s*255,\s*0\.06\);/);
  const kpiActive = ruleBody(
    modalsCss,
    /\.ks-plugin-kpi-box\.active\s*\{([^}]+)\}/,
    ".ks-plugin-kpi-box.active",
  );
  assert.match(kpiActive, /border-color:\s*rgba\(255,\s*255,\s*255,\s*0\.085\);/);
  assert.doesNotMatch(kpiActive, /box-shadow:/);
  const rankDetail = ruleBody(modalsCss, /\.ks-plugin-rank-detail\s*\{([^}]+)\}/, ".ks-plugin-rank-detail");
  assert.match(rankDetail, /background:\s*transparent;/);
  assert.match(rankDetail, /border:\s*none;/);
  const dockSection = modalsCss.slice(
    modalsCss.indexOf(".ks-plugin-dock-bar"),
    modalsCss.indexOf(".ks-plugin-drawer-wrap"),
  );
  assert.doesNotMatch(dockSection, /gradient\(/i, "zero gradients in bottom-dock plugin panel");

  // 6. Entity avatar picker tiles (.ks-avatar-tile)
  const avatarTile = ruleBody(sidebarCss, /\.ks-avatar-tile\s*\{([^}]+)\}/, ".ks-avatar-tile");
  assert.match(avatarTile, /background:\s*#0d0d11;/);
  assert.doesNotMatch(avatarTile, /#141413|#262522/);
  const avatarTileHover = ruleBody(sidebarCss, /\.ks-avatar-tile:hover\s*\{([^}]+)\}/, ".ks-avatar-tile:hover");
  assert.match(avatarTileHover, /background:\s*#15151d;/);
  assert.match(avatarTileHover, /border-color:\s*#30303d;/);
  const avatarTileActive = ruleBody(sidebarCss, /\.ks-avatar-tile\.active\s*\{([^}]+)\}/, ".ks-avatar-tile.active");
  assert.match(avatarTileActive, /background:\s*#181822;/);

  // 7. Source manuscript bar in right drawer (.source-manuscript-bar & inner chips)
  const smbBar = ruleBody(drawerCss, /\.source-manuscript-bar\s*\{([^}]+)\}/, ".source-manuscript-bar");
  assert.match(smbBar, /background:\s*#0a0a0e;/);
  assert.match(smbBar, /border:\s*1px solid var\(--border-hairline\);/);
  const smbReturn = ruleBody(
    drawerCss,
    /\.source-return-btn,\s*\.smb-return-btn\s*\{([^}]+)\}/,
    ".smb-return-btn",
  );
  assert.match(smbReturn, /background:\s*transparent;/);
  assert.match(smbReturn, /border:\s*1px solid transparent;/);
  const smbChip = ruleBody(
    drawerCss,
    /\.smb-link-chip,\s*\.smb-source-chip\s*\{([^}]+)\}/,
    ".smb-source-chip",
  );
  assert.match(smbChip, /background:\s*transparent;/);
  assert.match(smbChip, /border:\s*1px solid transparent;/);

  // 8. Settings mode library cards (.ks-mode-lib-card, .ks-mode-lib-source-pill, .ks-theme-mode-badge)
  const modeActive = ruleBody(
    settingsCss,
    /\.ks-mode-lib-card\.is-selected,\s*\.ks-mode-lib-card\.is-active\s*\{([^}]+)\}/,
    ".ks-mode-lib-card active",
  );
  assert.match(modeActive, /background:\s*#14141a;/);
  assert.match(modeActive, /border-color:\s*#4a4a5a;/);
  assert.doesNotMatch(settingsCss, /#5282c8/i, "no discordant blue selection border in settings");
  const modePill = ruleBody(
    settingsCss,
    /\.ks-mode-lib-source-pill\s*\{([^}]+)\}/,
    ".ks-mode-lib-source-pill",
  );
  assert.match(modePill, /border-radius:\s*4px;/);
  assert.doesNotMatch(settingsCss, /99px|999px/, "no 99px/999px stadium pills in settings.css");

  // 9. Empty workspace full-stage card (.ks-empty-workspace-card)
  const emptyCard = ruleBody(
    modalsCss,
    /\.ks-empty-workspace-card\s*\{([^}]+)\}/,
    ".ks-empty-workspace-card",
  );
  assert.match(emptyCard, /background:\s*#0b0b0e;/);
  assert.match(emptyCard, /border:\s*1px solid #1f1f27;/);
  const emptyMissingRow = ruleBody(
    modalsCss,
    /\.ks-empty-missing-row\s*\{([^}]+)\}/,
    ".ks-empty-missing-row",
  );
  assert.match(emptyMissingRow, /background:\s*#060608;/);
  assert.match(emptyMissingRow, /border:\s*1px solid #1e1e26;/);

  // Global guards across all edited stylesheets
  for (const [name, css] of [
    ["sidebar.css", sidebarCss],
    ["overview-and-hud.css", overviewCss],
    ["modals-and-plugins.css", modalsCss],
    ["settings.css", settingsCss],
  ] as const) {
    assert.doesNotMatch(css, /99px|999px/, `${name} avoids 99px/999px stadium pills`);
  }
  assert.doesNotMatch(sidebarCss, /border-left\s*:/i, "sidebar.css uses zero left-border highlights");
  assert.doesNotMatch(overviewCss, /border-left\s*:/i, "overview-and-hud.css uses zero left-border highlights");
  assert.doesNotMatch(settingsCss, /border-left\s*:/i, "settings.css uses zero left-border highlights");
});

test("Entity highlight zero-jitter header, floating canvas indicator, ribbon dot, and layered empty-canvas click dismissal", async () => {
  const { resolveCanvasEmptyClickClearPlan, setSingleCanvasNodeSelection } = await import(
    "./workbench/canvas/selection.ts"
  );
  const { wireCanvasClick } = await import("./workbench/canvas/interaction/canvasClick.ts");
  const { wb } = await import("./workbench/core/state.ts");
  const { resetSidebarStoreForTest, sidebarStore } = await import("./workbench/sidebar/sidebarStore.ts");

  // 1. Pure layered empty-canvas dismissal plan (mirrors Esc)
  assert.deepEqual(
    resolveCanvasEmptyClickClearPlan({ hasNodeSelection: true, hasHighlightedEntity: true }),
    { clearNodeSelection: true, clearEntityFilter: false },
  );
  assert.deepEqual(
    resolveCanvasEmptyClickClearPlan({ hasNodeSelection: false, hasHighlightedEntity: true }),
    { clearNodeSelection: false, clearEntityFilter: true },
  );
  assert.deepEqual(
    resolveCanvasEmptyClickClearPlan({ hasNodeSelection: false, hasHighlightedEntity: false }),
    { clearNodeSelection: false, clearEntityFilter: false },
  );

  // 2. Runtime wireCanvasClick empty background click behavior (layered 2-step + drag guard)
  const prevWin = (globalThis as any).window;
  const prevDoc = (globalThis as any).document;
  const prevSnap = wb.SNAP;
  const prevSelected = new Set(wb.selectedNodeIds);
  const prevPinned = new Set(wb.pinnedDetailNodeIds);
  const prevFocused = wb.focusedNodeId;
  const prevHitBoxes = wb.renderedNodeHitBoxes;
  const prevPanX = wb.panX;
  const prevPanY = wb.panY;
  const prevZoom = wb.zoom;
  const ipcCalls: Array<{ command: string; payload: Record<string, unknown> }> = [];

  try {
    resetSidebarStoreForTest();
    (globalThis as any).document = {
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    wb.renderedNodeHitBoxes = [];
    wb.panX = 0;
    wb.panY = 0;
    wb.zoom = 1;
    wb.SNAP = {
      active_project_id: "proj-test",
      active_file_path: "cases/demo.md",
      vault_files: [],
      highlighted_entity: "Elena",
      scene: { nodes: [], edges: [], entity_ribbons: {} },
    } as any;

    (globalThis as any).window = {
      __TAURI__: {
        core: {
          invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
            if (cmd === "dispatch_ipc") {
              ipcCalls.push({
                command: String(args.command ?? ""),
                payload: (args.payload ?? {}) as Record<string, unknown>,
              });
              return { snapshot_omitted: true, result: null, error: null };
            }
            return wb.SNAP;
          },
        },
      },
    };

    const listeners: Record<string, Array<(ev: any) => void>> = {};
    const fakeCanvas = {
      addEventListener: (type: string, fn: (ev: any) => void) => {
        (listeners[type] ??= []).push(fn);
      },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    } as unknown as HTMLCanvasElement;
    const pointer = { dragMoved: false } as any;
    wireCanvasClick(fakeCanvas, pointer);
    const dispatchEmptyClick = () => {
      for (const fn of listeners.click ?? []) {
        fn({ clientX: 400, clientY: 300, shiftKey: false, stopPropagation() {} });
      }
    };

    // Drag-end clicks never clear node selection or entity highlight
    setSingleCanvasNodeSelection("#n-1", false);
    pointer.dragMoved = true;
    dispatchEmptyClick();
    assert.equal(wb.selectedNodeIds.size, 1);
    assert.equal(ipcCalls.length, 0);

    // First real click on empty canvas clears node selection first, preserving entity spotlight
    pointer.dragMoved = false;
    dispatchEmptyClick();
    assert.equal(wb.selectedNodeIds.size, 0);
    assert.equal(wb.focusedNodeId, null);
    assert.equal(ipcCalls.length, 0, "first click preserves locked entity spotlight while clearing node selection");

    // Second click on empty canvas (or single click when no node was selected) clears highlighted_entity
    dispatchEmptyClick();
    assert.equal(sidebarStore.getState().optimisticHighlightedEntity, null);
    assert.equal(
      ipcCalls.some((c) => c.command === "highlight_entity_thread" && c.payload.entity_name === null),
      true,
      "empty canvas click with no selected node clears locked entity highlight",
    );
  } finally {
    resetSidebarStoreForTest();
    wb.SNAP = prevSnap;
    wb.selectedNodeIds = prevSelected;
    wb.pinnedDetailNodeIds = prevPinned;
    wb.focusedNodeId = prevFocused;
    wb.renderedNodeHitBoxes = prevHitBoxes;
    wb.panX = prevPanX;
    wb.panY = prevPanY;
    wb.zoom = prevZoom;
    if (prevWin === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = prevWin;
    if (prevDoc === undefined) delete (globalThis as any).document;
    else (globalThis as any).document = prevDoc;
  }

  // 3. Markup, CSS zero-jitter & Editorial Obsidian guards
  assert.ok(
    INDEX_HTML.includes('id="ribbon-entity-filter-dot" hidden aria-hidden="true"'),
    "index.html includes #ribbon-entity-filter-dot inside #ribbon-entities-btn",
  );
  assert.ok(
    INDEX_HTML.includes(
      'id="ks-entity-filter-pill" data-react-island="canvas-entity-filter" hidden',
    ),
    "index.html includes empty #ks-entity-filter-pill React island container",
  );

  const sidebarCss = readFileSync(new URL("./styles/sidebar.css", import.meta.url), "utf8");
  const overviewCss = readFileSync(new URL("./styles/overview-and-hud.css", import.meta.url), "utf8");
  const drawerEditorCss = readFileSync(new URL("./styles/drawer-editor.css", import.meta.url), "utf8");
  const canvasStageCss = readFileSync(new URL("./styles/canvas-stage.css", import.meta.url), "utf8");
  const modalsCss = readFileSync(new URL("./styles/modals-and-plugins.css", import.meta.url), "utf8");
  const drawerSrc = readFileSync(new URL("./workbench/editor/documentDrawer.ts", import.meta.url), "utf8");

  assert.match(
    sidebarCss,
    /\.ks-sidebar\s*\{[^}]*padding:\s*0;/,
    "Left sidebar has zero top padding so its tab headers sit flush with right-pane headers",
  );
  assert.match(
    sidebarCss,
    /\.sidebar-section-header\s*\{[^}]*height:\s*38px;[^}]*min-height:\s*38px;[^}]*box-sizing:\s*border-box;[^}]*margin:\s*0;[^}]*border-bottom:\s*1px solid var\(--border-hairline\);/,
    "All left sidebar tab headers (Docs, Entities, Mutations, plugins) share uniform 38px border-box height and continuous hairline",
  );
  assert.match(
    drawerEditorCss,
    /^\s*\.drawer-head\s*\{[^}]*height:\s*38px;/m,
    "Right drawer header shares 38px height with left sidebar headers",
  );
  assert.match(
    canvasStageCss,
    /^\s*\.pane-tab-bar\s*\{[^}]*height:\s*38px;/m,
    "Canvas top toolbar shares 38px height with left sidebar headers",
  );
  assert.match(
    sidebarCss,
    /\.sidebar-primary-docs\s*>\s*\.sidebar-section-header\s+\.ks-sidebar-action-btn,\s*\.sidebar-primary-docs\s*>\s*\.sidebar-section-header\s+\.ks-sidebar-action-btn\.tree-view-mode-btn\s*\{[^}]*height:\s*26px;[^}]*min-height:\s*26px;[^}]*line-height:\s*1;/,
    "Docs sidebar header action buttons use 26px height inside the 38px header",
  );
  assert.match(
    modalsCss,
    /^\s*\.ks-sidebar-action-btn\s*\{[^}]*height:\s*26px;[^}]*min-height:\s*26px;[^}]*line-height:\s*1;/m,
    "Plugin sidebar header action buttons use 26px height inside the 38px header",
  );
  assert.match(
    sidebarCss,
    /\.entity-clear-filter-btn\s*\{[^}]*height:\s*22px;/,
    "Entities clear filter button has compact 22px height inside 38px header",
  );
  assert.match(
    sidebarCss,
    /\.ribbon-entity-filter-dot\s*\{[^}]*width:\s*5px;[^}]*height:\s*5px;[^}]*border-radius:\s*50%;/,
    "Ribbon entity filter indicator uses 5px circular dot",
  );

  const floatingPillsCss = overviewCss.slice(overviewCss.indexOf(".ks-jump-return-pill"));
  assert.ok(floatingPillsCss.includes(".ks-jump-return-pill,\n  .ks-entity-filter-pill {"));
  assert.ok(floatingPillsCss.includes("top: 48px;"));
  assert.ok(floatingPillsCss.includes("left: 12px;"));
  assert.ok(floatingPillsCss.includes("right: 12px;"));
  assert.ok(floatingPillsCss.includes("border: 1px solid var(--border-hairline);"));
  assert.ok(floatingPillsCss.includes("border-radius: 6px;"));
  assert.ok(floatingPillsCss.includes(".ks-jump-return-main,\n  .ks-entity-filter-main {"));
  assert.ok(floatingPillsCss.includes(".ks-jump-return-clear,\n  .ks-entity-filter-clear {"));
  assert.ok(!floatingPillsCss.includes("border-left"));
  assert.ok(!floatingPillsCss.includes("999px"));
  assert.ok(!floatingPillsCss.includes("gradient("));
  assert.ok(
    sidebarCss.includes('.ks-workspace[data-sidebar-resizing="true"] .ks-entity-filter-pill'),
  );
  assert.ok(drawerSrc.includes('"#ks-entity-filter-pill"'));

  // 4. Canvas top toolbar (.pane-tab-bar) left/right visual parity (buttons, badges, plugin items, menus)
  assert.ok(
    canvasStageCss.includes(".scope-doc-count,\n  .ks-trigger-badge {"),
    "top-left scope count badge and top-right view angle badge share one Editorial Obsidian rule",
  );
  assert.ok(
    canvasStageCss.includes(".ks-toolbar-trigger-btn,\n  .pane-tab-bar .ks-plugin-toolbar-btn {"),
    "plugin canvas toolbar buttons share transparent 26px ghost styling with built-in toolbar triggers",
  );
  assert.match(canvasStageCss, /\.ks-toolbar-droplist\s*\{[^}]*background:\s*#0E0E13;/);
  assert.doesNotMatch(canvasStageCss, /border-left\s*:/i, "canvas-stage.css uses zero left-border highlights");
});

test("Adaptive A1 node hover-intent store, smart avoidance placement, and DOM/CSS Editorial Obsidian invariants", async () => {
  const {
    HOVER_PEEK_COLD_DELAY_MS,
    HOVER_PEEK_FAST_MOVE_EXTRA_MS,
    HOVER_PEEK_WARM_DELAY_MS,
    NODE_INSPECTOR_RIGHT_MIN_CANVAS_WIDTH,
    computeHoverPeekPlacement,
    nodeDetailStore,
    notifyCanvasNodePointerHover,
    notifyCanvasNodePointerLeave,
    releaseHoverPeekGestureSuppression,
    resetNodeDetailStore,
    resolveAdaptiveInspectorDockMode,
    resolveHoverPeekDelayMs,
    suppressHoverPeekForGesture,
    syncNodeDetailSelection,
  } = await import("./workbench/canvas/detailCard/nodeDetailStore.ts");

  try {
    // 1. Adaptive A1 docking: right when drawer closed & width >= 820px; bottom when drawer opens or narrow
    assert.equal(
      resolveAdaptiveInspectorDockMode({ canvasWidth: NODE_INSPECTOR_RIGHT_MIN_CANVAS_WIDTH, rightDrawerExpanded: false }),
      "right",
    );
    assert.equal(
      resolveAdaptiveInspectorDockMode({ canvasWidth: NODE_INSPECTOR_RIGHT_MIN_CANVAS_WIDTH - 1, rightDrawerExpanded: false }),
      "bottom",
    );
    assert.equal(
      resolveAdaptiveInspectorDockMode({ canvasWidth: 1400, rightDrawerExpanded: true }),
      "bottom",
    );

    // 2. Hover intent delay: cold dwell vs fast transit penalty vs warm handoff
    assert.equal(
      resolveHoverPeekDelayMs({ hasActivePeek: false, nowMs: 1000, warmUntilMs: 0, speedPxPerMs: 0.4 }),
      HOVER_PEEK_COLD_DELAY_MS,
    );
    assert.equal(
      resolveHoverPeekDelayMs({ hasActivePeek: false, nowMs: 1000, warmUntilMs: 0, speedPxPerMs: 2.4 }),
      HOVER_PEEK_COLD_DELAY_MS + HOVER_PEEK_FAST_MOVE_EXTRA_MS,
    );
    assert.equal(
      resolveHoverPeekDelayMs({ hasActivePeek: true, nowMs: 1000, warmUntilMs: 0, speedPxPerMs: 3.0 }),
      HOVER_PEEK_WARM_DELAY_MS,
    );
    assert.equal(
      resolveHoverPeekDelayMs({ hasActivePeek: false, nowMs: 1000, warmUntilMs: 1200, speedPxPerMs: 2.5 }),
      HOVER_PEEK_WARM_DELAY_MS,
    );

    // 3. Smart avoidance placement: prefers right, flips left near right inspector, never overlaps anchor box
    const midAnchor = { left: 260, top: 240, right: 380, bottom: 300, cx: 320, cy: 270 };
    const rightPlace = computeHoverPeekPlacement({
      anchor: midAnchor,
      viewportW: 1200,
      viewportH: 800,
      cardW: 252,
      cardH: 136,
      rightInset: 348,
    });
    assert.equal(rightPlace.side, "right");
    assert.ok(rightPlace.x >= midAnchor.right + 12, "right placement clears node anchor");

    const nearInspectorAnchor = { left: 680, top: 240, right: 800, bottom: 300, cx: 740, cy: 270 };
    const leftPlace = computeHoverPeekPlacement({
      anchor: nearInspectorAnchor,
      viewportW: 1200,
      viewportH: 800,
      cardW: 252,
      cardH: 136,
      rightInset: 348,
    });
    assert.equal(leftPlace.side, "left");
    assert.ok(leftPlace.x + 252 <= nearInspectorAnchor.left - 12, "left flip avoids both node and right inspector");

    // 4. Store lifecycle: immediate hover, duplicate suppression on select, gesture suppression & leave
    resetNodeDetailStore();
    notifyCanvasNodePointerHover("n-101", "main", midAnchor, { immediate: true });
    assert.equal(nodeDetailStore.getState().peekNodeId, "n-101");
    syncNodeDetailSelection({ selectedNodeIds: ["n-101"], focusedNodeId: "n-101" });
    assert.equal(nodeDetailStore.getState().peekNodeId, null, "selecting hovered node clears duplicate peek");
    assert.deepEqual(nodeDetailStore.getState().selectedNodeIds, ["n-101"]);

    notifyCanvasNodePointerHover("n-102", "main", midAnchor, { immediate: true });
    assert.equal(nodeDetailStore.getState().peekNodeId, "n-102");
    suppressHoverPeekForGesture(0);
    assert.equal(nodeDetailStore.getState().peekNodeId, null);
    assert.equal(nodeDetailStore.getState().gestureSuppressed, true);
    releaseHoverPeekGestureSuppression();
    notifyCanvasNodePointerLeave(true);

    // 5. DOM host, CSS Editorial Obsidian & outside-click exemption invariants
    assert.ok(
      INDEX_HTML.includes('id="ks-canvas-node-detail-host" data-react-island="canvas-node-detail"'),
      "index.html includes empty #ks-canvas-node-detail-host React island container",
    );
    const nodeDetailCss = readFileSync(new URL("./styles/node-detail.css", import.meta.url), "utf8");
    const sidebarCss = readFileSync(new URL("./styles/sidebar.css", import.meta.url), "utf8");
    const drawerSrc = readFileSync(new URL("./workbench/editor/documentDrawer.ts", import.meta.url), "utf8");
    const pointerDragSrc = readFileSync(new URL("./workbench/canvas/interaction/pointerDrag.ts", import.meta.url), "utf8");
    assert.doesNotMatch(nodeDetailCss, /border-left\s*:/i, "node-detail.css uses zero left-border highlights");
    assert.doesNotMatch(nodeDetailCss, /gradient\(/i, "node-detail.css uses zero CSS gradients");
    assert.ok(
      nodeDetailCss.includes("grid-template-columns: repeat(2, minmax(0, 1fr));"),
      "bottom-docked dual-column inspector splits left and right columns 50/50",
    );
    assert.ok(
      !nodeDetailCss.includes(".ks-nd-actions-inline"),
      "bottom-docked inspector does not render a divider-split inline actions block in the right column",
    );
    assert.ok(
      nodeDetailCss.includes(".ks-nd-action-icon") && !nodeDetailCss.includes(".ks-nd-action-dot"),
      "detail inspector action buttons use tinted MingCute icons instead of color dots",
    );
    assert.match(
      nodeDetailCss,
      /\.ks-nd-header-left\s*\{[^}]*flex-wrap:\s*wrap;[^}]*overflow:\s*hidden;/,
      "header left badges wrap and clip cleanly instead of overlapping #id/close on narrow widths",
    );
    assert.match(
      nodeDetailCss,
      /\.ks-nd-inspector\[data-narrow="true"\]\s+\.ks-nd-bottom-grid\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;/,
      "narrow bottom inspector stacks sections in a vertical flex scroller instead of a collapsing grid",
    );
    assert.match(
      nodeDetailCss,
      /\.ks-nd-inspector\[data-narrow="true"\]\s+\.ks-nd-bottom-col\s*\{[^}]*flex:\s*0 0 auto;[^}]*min-height:\s*auto;/,
      "narrow stacked columns keep intrinsic height so upper content never overlaps lower sections",
    );
    assert.ok(nodeDetailCss.includes("z-index: 25;"), "detail host stays below zoom HUD, help popover & dock");
    assert.ok(sidebarCss.includes('.ks-workspace[data-sidebar-resizing="true"] .ks-nd-inspector'));
    assert.ok(drawerSrc.includes('"#ks-canvas-node-detail-host"'));
    assert.ok(
      pointerDragSrc.includes("hitTestCardEntityChip(worldMouseX, worldMouseY)"),
      "pointerDrag.ts exempts entity chips from starting a node drag",
    );
  } finally {
    resetNodeDetailStore();
  }
});

test("global app UI zoom: presets, clamping, shortcuts, macOS traffic-light insets, and native IPC bridge", async () => {
  const {
    APP_ZOOM_DEFAULT,
    APP_ZOOM_MAX,
    APP_ZOOM_MIN,
    APP_ZOOM_PRESETS,
    APP_ZOOM_STORAGE_KEY,
    appZoomStore,
    applyAppZoom,
    classifyAppZoomShortcut,
    computeMacOverlayTrafficLightInsets,
    formatAppZoomPercent,
    normalizeAppZoomFactor,
    resetAppZoomForTest,
    resolveNextAppZoomStep,
    restorePersistedAppZoom,
    stepAppZoom,
  } = await import("./workbench/settings/appZoom.ts");
  const { isWindowFullscreenAtZoom } = await import("./workbench/core/windowChrome.ts");

  // 1. Normalization & bounds clamping
  assert.equal(normalizeAppZoomFactor(1.25), 1.25);
  assert.equal(normalizeAppZoomFactor("0.8"), 0.8);
  assert.equal(normalizeAppZoomFactor(0.1), APP_ZOOM_MIN);
  assert.equal(normalizeAppZoomFactor(4.5), APP_ZOOM_MAX);
  assert.equal(normalizeAppZoomFactor(Number.NaN), APP_ZOOM_DEFAULT);
  assert.equal(normalizeAppZoomFactor(-1), APP_ZOOM_DEFAULT);
  assert.equal(normalizeAppZoomFactor("bad"), APP_ZOOM_DEFAULT);
  assert.equal(formatAppZoomPercent(1.25), "125%");

  // 2. Stepper traverses APP_ZOOM_PRESETS cleanly and clamps at boundaries
  assert.equal(resolveNextAppZoomStep(1.0, "in"), 1.1);
  assert.equal(resolveNextAppZoomStep(1.1, "in"), 1.25);
  assert.equal(resolveNextAppZoomStep(APP_ZOOM_MAX, "in"), APP_ZOOM_MAX);
  assert.equal(resolveNextAppZoomStep(1.0, "out"), 0.9);
  assert.equal(resolveNextAppZoomStep(APP_ZOOM_MIN, "out"), APP_ZOOM_MIN);
  assert.ok(APP_ZOOM_PRESETS.includes(1.0));

  // 3. Shortcut classification (Cmd/Ctrl +, -, 0, numpad, Shift+=)
  assert.equal(classifyAppZoomShortcut({ metaKey: true, key: "=" }), "in");
  assert.equal(classifyAppZoomShortcut({ metaKey: true, shiftKey: true, key: "+" }), "in");
  assert.equal(classifyAppZoomShortcut({ ctrlKey: true, key: "+", code: "NumpadAdd" }), "in");
  assert.equal(classifyAppZoomShortcut({ metaKey: true, key: "-" }), "out");
  assert.equal(classifyAppZoomShortcut({ ctrlKey: true, key: "_", code: "Minus" }), "out");
  assert.equal(classifyAppZoomShortcut({ metaKey: true, key: "0" }), "reset");
  assert.equal(classifyAppZoomShortcut({ metaKey: true, shiftKey: true, key: "0" }), null);
  assert.equal(classifyAppZoomShortcut({ metaKey: true, altKey: true, key: "=" }), null);
  assert.equal(classifyAppZoomShortcut({ key: "=" }), null);

  // 4. macOS overlay traffic-light insets keep native clearance at <100% zoom and avoid bloated gaps at >100%
  assert.deepEqual(computeMacOverlayTrafficLightInsets(1.0), { topbarInsetPx: 84, onboardingInsetPx: 84 });
  const inset75 = computeMacOverlayTrafficLightInsets(0.75);
  assert.ok((12 + inset75.topbarInsetPx) * 0.75 >= 96, "75% zoom clears macOS traffic lights (x=78pt + 18pt gap)");
  const inset150 = computeMacOverlayTrafficLightInsets(1.5);
  assert.ok((12 + inset150.topbarInsetPx) * 1.5 >= 96 && inset150.topbarInsetPx < 84);

  // 5. Fullscreen detection stays accurate under WebView pageZoom
  assert.equal(
    isWindowFullscreenAtZoom({
      innerWidth: 1210,
      innerHeight: 786,
      screenWidth: 1512,
      screenHeight: 982,
      zoomFactor: 1.25,
    }),
    true,
  );
  assert.equal(
    isWindowFullscreenAtZoom({
      innerWidth: 1210,
      innerHeight: 740,
      screenWidth: 1512,
      screenHeight: 982,
      zoomFactor: 1.25,
    }),
    false,
  );

  // 6. Native Tauri command dispatch + localStorage persistence + CSS overlay rule presence
  const invoked: Array<{ cmd: string; args: Record<string, unknown> }> = [];
  const storage = new Map<string, string>();
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  try {
    const cssProps = new Map<string, string>();
    const dataset: Record<string, string> = {};
    (globalThis as Record<string, unknown>).document = {
      documentElement: {
        dataset,
        style: {
          setProperty: (k: string, v: string) => cssProps.set(k, v),
          removeProperty: (k: string) => cssProps.delete(k),
        },
      },
      getElementById: () => null,
    };
    (globalThis as Record<string, unknown>).window = {
      innerWidth: 1440,
      innerHeight: 900,
      screen: { width: 1512, height: 982 },
      localStorage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => storage.set(k, v),
        removeItem: (k: string) => storage.delete(k),
      },
      __TAURI_INTERNALS__: {
        invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
          invoked.push({ cmd, args });
          return args.factor;
        },
      },
    };

    resetAppZoomForTest();
    assert.equal(stepAppZoom("in", { notifyToast: false }), 1.1);
    assert.equal(appZoomStore.getState().factor, 1.1);
    assert.equal(storage.get(APP_ZOOM_STORAGE_KEY), "1.1");
    assert.equal(dataset.appZoom, "110");
    assert.equal(dataset.appZoomed, "true");
    assert.equal(cssProps.has("zoom"), false, "native Tauri mode must not double-zoom via CSS");
    assert.equal(invoked[invoked.length - 1]?.cmd, "set_app_zoom");
    assert.equal(invoked[invoked.length - 1]?.args.factor, 1.1);

    // Restoring persisted state reloads saved zoom factor
    appZoomStore.getState().setFactor(1.0);
    assert.equal(restorePersistedAppZoom(), 1.1);
    assert.equal(appZoomStore.getState().factor, 1.1);

    // Resetting back to 100% clears storage key and CSS vars
    applyAppZoom(1.0, { persist: true, notifyToast: false });
    assert.equal(storage.has(APP_ZOOM_STORAGE_KEY), false);
    assert.equal(dataset.appZoom, "100");
    assert.equal(dataset.appZoomed, "false");
    assert.equal(cssProps.has("--ks-mac-overlay-inset"), false);
  } finally {
    resetAppZoomForTest();
    if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWindow;
    if (prevDocument === undefined) delete (globalThis as Record<string, unknown>).document;
    else (globalThis as Record<string, unknown>).document = prevDocument;
  }

  assert.ok(
    WORKBENCH_CSS.includes('[data-window-chrome="mac-overlay"][data-app-zoomed="true"] .topbar-left'),
    "topbar.css compensates macOS traffic lights when zoomed",
  );
  assert.ok(
    WORKBENCH_CSS.includes('[data-window-chrome="mac-overlay"][data-app-zoomed="true"] .ks-onb-topbar-left'),
    "onboarding.css compensates macOS traffic lights when zoomed",
  );
});

test("New Project & Preferences modals share cool Editorial Obsidian shell, sliding tabs, and zero divider cages", () => {
  const dialogTsx = readFileSync(new URL("./components/ui/dialog.tsx", import.meta.url), "utf8");
  const selectTsx = readFileSync(new URL("./components/ui/select.tsx", import.meta.url), "utf8");
  const menuTsx = readFileSync(new URL("./components/ui/dropdown-menu.tsx", import.meta.url), "utf8");
  const inputTsx = readFileSync(new URL("./components/ui/input.tsx", import.meta.url), "utf8");
  const projectDialogsTsx = readFileSync(
    new URL("./workbench/ui/ProjectDialogs.tsx", import.meta.url),
    "utf8",
  );
  const settingsDialogTsx = readFileSync(
    new URL("./workbench/ui/SettingsDialog.tsx", import.meta.url),
    "utf8",
  );
  const settingsUpdateTsx = readFileSync(
    new URL("./workbench/ui/SettingsAppUpdateIsland.tsx", import.meta.url),
    "utf8",
  );
  const settingsMcpTsx = readFileSync(
    new URL("./workbench/ui/SettingsMcpIsland.tsx", import.meta.url),
    "utf8",
  );
  const settingsCss = readFileSync(new URL("./styles/settings.css", import.meta.url), "utf8");
  const modalsCss = readFileSync(new URL("./styles/modals-and-plugins.css", import.meta.url), "utf8");

  // 1. Shared Base UI primitives use cool Editorial Obsidian surfaces and unboxed footers
  assert.ok(dialogTsx.includes("bg-[#030305]/78"), "DialogOverlay uses dark frosted obsidian backdrop");
  assert.ok(dialogTsx.includes("border-border") && dialogTsx.includes("bg-background"), "DialogContent uses the shared card and hairline");
  assert.ok(dialogTsx.includes("rounded-(--radius-dialog)"), "DialogContent uses the shared dialog radius");
  assert.ok(!dialogTsx.includes("-mx-4 -mb-4"), "DialogFooter avoids legacy boxed negative-margin bar");
  for (const control of [inputTsx, selectTsx]) {
    assert.ok(control.includes("border-(--border-well)") && control.includes("bg-input"), "Input and SelectTrigger use the shared well");
  }
  for (const menu of [menuTsx, selectTsx]) {
    assert.ok(menu.includes("border-(--border-popover)") && menu.includes("bg-popover"), "Menus share the popover surface");
    assert.ok(menu.includes("rounded-(--radius-menu)") && menu.includes("p-(--space-menu-inset)"));
    assert.ok(menu.includes("gap-(--space-menu-gap)") && menu.includes("rounded-(--radius-item)"));
  }

  // 2. CreateProjectDialog uses sliding 4-tab switcher, dot-only 5-layer chain, inline detect dot, unboxed footer, and keyed 1-col/2-col grids (PIT-50, PIT-07)
  assert.ok(projectDialogsTsx.includes("ks-proj-theme-slider"), "CreateProjectDialog uses sliding tab pill");
  assert.ok(projectDialogsTsx.includes("ks-proj-identity-grid"), "CreateProjectDialog stacks name & summary");
  const identityGridRule =
    modalsCss.match(/\.ks-proj-identity-grid\s*\{([^}]+)\}/)?.[1] ?? "";
  assert.match(
    identityGridRule,
    /grid-template-columns:\s*minmax\(0,\s*1fr\);/,
    "CreateProjectDialog stacks project name and summary into separate full-width rows",
  );
  assert.ok(
    /<Textarea[\s\S]*?id="new-proj-desc"[\s\S]*?rows=\{2\}/.test(projectDialogsTsx),
    "CreateProjectDialog renders summary with a 2-row Textarea",
  );
  assert.ok(projectDialogsTsx.includes("ks-proj-detect-inline"), "CreateProjectDialog inlines folder status");
  assert.ok(
    !projectDialogsTsx.includes("TAG_LAYER_CLASSES"),
    "CreateProjectDialog avoids boxed rainbow tag pills",
  );
  assert.ok(
    projectDialogsTsx.includes("ks-modal-submit-btn") && projectDialogsTsx.includes("ks-modal-cancel-btn"),
    "CreateProjectDialog shares primary/ghost modal buttons with SettingsDialog",
  );
  assert.ok(
    projectDialogsTsx.includes("key={activeThemeTab}") &&
      projectDialogsTsx.includes('data-columns={isSingleColumn ? "1" : "2"}') &&
      !projectDialogsTsx.includes("is-full-span"),
    "CreateProjectDialog remounts keyed single/two-column grids instead of toggling hidden cards with is-full-span (PIT-50)",
  );
  assert.ok(
    projectDialogsTsx.includes("ks-proj-mode-check") &&
      !projectDialogsTsx.includes("ks-proj-mode-radio"),
    "CreateProjectDialog uses quiet monochrome check mark rather than form radio bullseye",
  );
  const themeTabIcons = [
    ...projectDialogsTsx.matchAll(
      /\{\s*id:\s*"(?:universal|strategy|humanistic|creative)"[^}]*icon:\s*"([^"]+)"\s*\}/g,
    ),
  ].map((m) => m[1]);
  assert.equal(themeTabIcons.length, 4, "CreateProjectDialog defines icons for all 4 theme tabs");
  assert.equal(
    new Set(themeTabIcons).size,
    4,
    "CreateProjectDialog theme tab icons must all be distinct",
  );
  assert.equal(
    themeTabIcons.includes("locate") && themeTabIcons.includes("target"),
    false,
    "CreateProjectDialog must not pair identical locate and target icons across tabs",
  );
  const modePanelInRule =
    modalsCss.match(/@keyframes ksProjModePanelIn\s*\{([\s\S]*?\n\s*\})/)?.[1] ?? "";
  assert.ok(
    modePanelInRule.length > 0 && !modePanelInRule.includes("translate3d"),
    "ksProjModePanelIn settles in place without vertical translate3d bounce",
  );
  const singleColGridRule =
    modalsCss.match(/\.ks-proj-mode-grid\[data-columns="1"\]\s*\{([^}]+)\}/)?.[1] ?? "";
  assert.match(singleColGridRule, /grid-template-columns:\s*minmax\(0,\s*1fr\);/);
  assert.match(singleColGridRule, /gap:\s*0;/);
  assert.equal(
    /\.ks-proj-mode-card\.is-full-span\s*\{/.test(modalsCss),
    false,
    "modals-and-plugins.css drops .ks-proj-mode-card.is-full-span spanning across 2-col gap (PIT-50)",
  );
  const modeCardRule = modalsCss.match(/\.ks-proj-mode-card\s*\{([^}]+)\}/)?.[1] ?? "";
  assert.match(
    modeCardRule,
    /box-shadow:\s*inset 0 1px 0 rgba\(255,\s*255,\s*255,\s*0\);/,
    "CreateProjectDialog mode card keeps transparent inset shadow at rest to avoid shadow jumps (PIT-07)",
  );

  // 3. SettingsDialog uses left-rail vertical nav, borderless hover rows, spatial group spacing, and single-client MCP tabs
  const settingsModeLibTsx = readFileSync(
    new URL("./workbench/ui/SettingsModeLibraryIsland.tsx", import.meta.url),
    "utf8",
  );
  const settingsPluginsTsx = readFileSync(
    new URL("./workbench/ui/SettingsPluginsIsland.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(settingsDialogTsx.includes('className="ks-settings-rail"'));
  assert.ok(settingsDialogTsx.includes('className="ks-settings-nav-indicator"'));
  assert.ok(settingsDialogTsx.includes('className="ks-settings-header"'));
  assert.ok(settingsDialogTsx.includes('className="ks-app-zoom-stepper"'));
  assert.ok(!settingsUpdateTsx.includes("ks-modal-primary-btn"), "Updater uses real .ks-modal-submit-btn");
  assert.ok(settingsUpdateTsx.includes("ks-modal-submit-btn"));
  assert.ok(settingsMcpTsx.includes('className="ks-mcp-client-tabs"'));
  assert.ok(settingsMcpTsx.includes('className="ks-mcp-grid"'));
  assert.ok(settingsModeLibTsx.includes('className="ks-mode-lib-collapse"'));
  assert.ok(settingsPluginsTsx.includes('className="ks-plugin-slots-details"'));

  const settingsByokTsx = readFileSync(
    new URL("./workbench/ui/SettingsByokIsland.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(settingsByokTsx.includes("ks-byok-form-row"));
  assert.ok(settingsByokTsx.includes('<ByokSwitch label={t("settings.byokAssistant")}'));
  assert.ok(settingsByokTsx.includes('className="ks-byok-foot-actions"'));
  assert.ok(!settingsByokTsx.includes("ks-provider-preset-sub"));
  assert.ok(!settingsByokTsx.includes("ks-chip-primary-tag"));
  assert.match(
    settingsCss,
    /#ks-settings-modal \.ks-settings-row > \[data-slot="select-trigger"\],\s*#ks-settings-modal \.ks-app-zoom-stepper\s*\{[^}]*width:\s*clamp\(/,
    "Settings zoom stepper aligns cleanly with right-column select triggers",
  );

  const settingsCardRule = modalsCss.match(/\.ks-settings-card\s*\{([^}]+)\}/)?.[1] ?? "";
  assert.ok(
    settingsCardRule.includes("clamp(") && settingsCardRule.includes("width:") && settingsCardRule.includes("height:"),
    ".ks-settings-card uses fluid clamp() width and height for large screens",
  );
  const settingsRailRule = settingsCss.match(/\.ks-settings-rail\s*\{([^}]+)\}/)?.[1] ?? "";
  assert.ok(settingsRailRule.includes("clamp("), ".ks-settings-rail scales fluidly across screen widths");
  const modeLibGridRule = settingsCss.match(/\.ks-mode-lib-grid\s*\{([^}]+)\}/)?.[1] ?? "";
  assert.ok(
    modeLibGridRule.includes("repeat(auto-fill, minmax(210px, 1fr))"),
    ".ks-mode-lib-grid adapts column count across screen widths",
  );

  const settingsRow = modalsCss.match(/\.ks-settings-row\s*\{([^}]+)\}/)?.[1] ?? "";
  assert.ok(!settingsRow.includes("border-bottom"), ".ks-settings-row drops bottom divider lines");
  const settingsGroupPlus = settingsCss.match(/\.ks-settings-group \+ \.ks-settings-group\s*\{([^}]+)\}/)?.[1] ?? "";
  assert.ok(!settingsGroupPlus.includes("border-top"), ".ks-settings-group uses spacing instead of border-top");
  const pluginCard = modalsCss.match(/\.ks-plugin-card\s*\{([^}]+)\}/)?.[1] ?? "";
  assert.ok(!pluginCard.includes("border-bottom"), ".ks-plugin-card drops bottom divider lines");
  const byokFoot = settingsCss.match(/\.ks-byok-foot\s*\{([^}]+)\}/)?.[1] ?? "";
  assert.ok(!byokFoot.includes("border-top"), ".ks-byok-foot drops heavy top divider line");

  // 4. Base UI Select / Popover / DropdownMenu use fixed positioning + transition-status styles (zero first-frame relayout flash)
  const popoverTsx = readFileSync(new URL("./components/ui/popover.tsx", import.meta.url), "utf8");
  assert.ok(selectTsx.includes('align = "start"'), "SelectContent defaults to start alignment to avoid anchor-width jump");
  for (const [name, src] of [
    ["select.tsx", selectTsx],
    ["popover.tsx", popoverTsx],
    ["dropdown-menu.tsx", menuTsx],
  ] as const) {
    assert.ok(src.includes('positionMethod="fixed"'), `${name} locks fixed positioning across measurement passes`);
    assert.ok(src.includes("data-starting-style:opacity-0"), `${name} animates via Base UI starting-style transitions`);
    assert.ok(src.includes("data-ending-style:opacity-0"), `${name} animates exit via Base UI ending-style transitions`);
    assert.ok(!src.includes("data-open:animate-in"), `${name} avoids premature CSS keyframe race before positioning`);
  }

  // 5. About tab vertical left-rail indicator + updater routing
  assert.ok(settingsCss.includes(".ks-settings-rail"), "Settings uses vertical left rail");
  assert.ok(settingsCss.includes(".ks-settings-nav-indicator"), "Settings left rail uses sliding indicator");
  assert.ok(
    settingsCss.includes('#ks-settings-modal[data-active-settings-tab="about"] .ks-settings-nav-indicator') &&
      settingsCss.includes("translate3d(0, 144px, 0)"),
    "Settings left-rail indicator slides vertically to 5th tab (about)",
  );
  const appUpdaterSrc = readFileSync(new URL("./workbench/settings/appUpdater.ts", import.meta.url), "utf8");
  const settingsControlsSrc = readFileSync(
    new URL("./workbench/settings/settingsControls.ts", import.meta.url),
    "utf8",
  );
  assert.ok(appUpdaterSrc.includes('openSettingsModalAtTab("about")'), "Updater routes to About tab");
  assert.ok(settingsControlsSrc.includes('"about"'), "Ribbon settings button routes to About tab when update dot is active");

  // 6. Unified cool Editorial Obsidian sliding hover pill (#181820 + rgba(255,255,255,0.06)) across every dropdown & menu
  assert.ok(
    selectTsx.includes("attachSlidingMenuHoverPill") &&
      selectTsx.includes('data-slot="menu-hover-pill"') &&
      selectTsx.includes("data-selected:bg-white/[0.055]"),
    "Base UI Select uses the unified sliding hover pill and selected wash",
  );
  assert.ok(
    menuTsx.includes("attachSlidingMenuHoverPill") &&
      menuTsx.includes('data-slot="menu-hover-pill"') &&
      !menuTsx.includes("data-highlighted:bg-accent"),
    "Base UI DropdownMenu uses the unified cool sliding hover pill (no legacy warm bg-accent)",
  );
  const byokListSrc = readFileSync(new URL("./workbench/ui/ByokModelList.tsx", import.meta.url), "utf8");
  const sidebarDocsSrc = readFileSync(new URL("./workbench/ui/SidebarDocsIsland.tsx", import.meta.url), "utf8");
  const agentMenusSrc = readFileSync(new URL("./workbench/ui/AgentMenusIsland.tsx", import.meta.url), "utf8");
  const timelineOverlaysSrc = readFileSync(
    new URL("./workbench/ui/TimelineOverlaysIsland.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(
    byokListSrc.includes("<DropdownMenuContent") && byokListSrc.includes("<SelectContent>"),
    "BYOK row actions and model filters use the shared sliding menu primitives",
  );
  assert.ok(
    sidebarDocsSrc.includes('data-has-hover-pill="true"') && sidebarDocsSrc.includes("useMenuHoverPill"),
    "Explorer context menu uses the unified sliding hover pill",
  );
  assert.ok(
    agentMenusSrc.includes('data-has-hover-pill="true"') && agentMenusSrc.includes("useMenuHoverPill"),
    "Agent conversation menu and model switcher use the unified sliding hover pill",
  );
  assert.ok(
    timelineOverlaysSrc.includes('data-has-hover-pill="true"') && timelineOverlaysSrc.includes("useMenuHoverPill"),
    "Timeline more menu uses the unified sliding hover pill",
  );
  const sidebarCss = readFileSync(new URL("./styles/sidebar.css", import.meta.url), "utf8");
  const agentCss = readFileSync(new URL("./styles/agent.css", import.meta.url), "utf8");
  const bottomDockCss = readFileSync(new URL("./styles/bottom-dock.css", import.meta.url), "utf8");
  const drawerEditorCss = readFileSync(new URL("./styles/drawer-editor.css", import.meta.url), "utf8");
  assert.match(sidebarCss, /\.ks-tree-context-menu\s*\{[^}]*background:\s*#0d0d12;/);
  assert.match(
    agentCss,
    /\.ap-conv-list:not\(\[data-has-hover-pill="true"\]\)\s+\.ap-conv-item:hover,\s*\.ap-conv-list:not\(\[data-has-hover-pill="true"\]\)\s+\.ap-conv-item:focus-visible\s*\{[^}]*background:\s*var\(--surface-hover-pill\);/,
  );
  assert.match(bottomDockCss, /\.timeline-more-menu\s*\{[^}]*background:\s*#0d0d12;/);
  assert.match(
    bottomDockCss,
    /\.timeline-more-menu:not\(\[data-has-hover-pill="true"\]\)\s+\.tl-more-item:hover\s*\{[^}]*background:\s*var\(--surface-hover-pill\);/,
  );
  assert.match(drawerEditorCss, /\.cm-ks-autocomplete-menu\s*\{[^}]*background:\s*#0d0d12;/);
  assert.match(
    drawerEditorCss,
    /\.cm-ks-autocomplete-menu:not\(\[data-has-hover-pill="true"\]\)\s+\.cm-ks-ac-item:hover\s*\{[^}]*background:\s*var\(--surface-hover-pill\);/,
  );
});

test("Humanized node references: linkifyAgentRefs shows clean summary without prefix text, puts explanation on hover, skips code blocks, and degrades missing IDs", async () => {
  const { formatNodeIdHoverTooltip } = await import("./index.ts");
  const { linkifyAgentRefs } = await import("./workbench/agent/agentRender.ts");
  const { wb } = await import("./workbench/core/state.ts");
  const prevSnap = wb.SNAP;
  const prevLang = wb.currentLang;
  try {
    wb.currentLang = "zh";
    wb.SNAP = {
      active_project_id: "proj-human-ref",
      active_branch_id: "main",
      projects: [{ project_id: "proj-human-ref", name: "Demo", mode: "adr_architect", case_count: 1 }],
      vault_files: [{ id: "01-rca", rel_path: "cases/01-rca.md", title: "线上排障复盘", kind: "case" }],
      scene: {
        nodes: [
          {
            node_id: "#n-k8m2x",
            branch_id: "main",
            case_id: "01-rca",
            kind: "根因",
            class: "claim",
            status: "stale",
            content: "连接池耗尽导致上游请求雪崩",
            line_number: 14,
            sources: ['sources/inc-01.md#L10-L22 "事故日志"'],
          },
        ],
        edges: [],
      },
    } as any;

    const tip = formatNodeIdHoverTooltip("#n-k8m2x", { includeContent: true, includePurpose: true });
    assert.ok(tip.includes("#n-k8m2x"), "hover tooltip retains anchor id");
    assert.ok(tip.includes("根因") && tip.includes("推断"), "hover tooltip explains resolved kind & semantic class even for legacy #n-xxx IDs");
    assert.ok(tip.includes("线上排障复盘") && tip.includes("01-rca.md 第 14 行"), "hover tooltip reveals definition document and line");
    assert.ok(tip.includes("sources/inc-01.md#L10-L22"), "hover tooltip lists @source provenance");
    assert.ok(!tip.includes("·"), "hover tooltip uses natural punctuation rather than middle dots");

    const html = linkifyAgentRefs(
      "<p>参考 <code>#n-k8m2x</code> 与 <strong>#n-k8m2x</strong>，以及缺失 <code>#n-missing</code></p><pre><code>#n-k8m2x</code></pre>",
    );
    // Inline button displays clean summary without prepending kind/prefix words or raw `#n-k8m2x`
    assert.ok(html.includes('data-ref-node="n-k8m2x"'), "keeps clean node id on data attribute");
    assert.ok(html.includes('<span class="ap-ref-text">连接池耗尽导致上游请求雪崩</span>'), "shows clean human summary inline");
    assert.ok(!html.includes('<span class="ap-ref-text">根因'), "does not inline verbose type prefix inside chip");
    assert.ok(html.includes('title="节点锚点 #n-k8m2x'), "embeds full hover explanation in title");
    assert.ok(html.includes('class="ap-ref ref-node is-missing" data-ref-node="n-missing"'), "degrades unknown node ID cleanly");
    assert.ok(html.includes("<pre><code>#n-k8m2x</code></pre>"), "never rewrites node tokens inside fenced code blocks");

    // Guard: zero middle-dot (`·`) separators across all localized UI dictionaries and shell HTML
    const { I18N } = await import("./browserEntry.ts");
    const zhDots = Object.entries(I18N.zh).filter(([, v]) => v.includes("·")).map(([k]) => k);
    const enDots = Object.entries(I18N.en).filter(([, v]) => v.includes("·")).map(([k]) => k);
    assert.deepEqual(zhDots, [], "I18N.zh must not use middle-dot separators");
    assert.deepEqual(enDots, [], "I18N.en must not use middle-dot separators");
    assert.equal(INDEX_HTML.includes("·"), false, "index.html must not use middle-dot separators");
  } finally {
    wb.SNAP = prevSnap;
    wb.currentLang = prevLang;
  }
});

test("Topbar and right-drawer header tabs keep breathing room and avoid double-border crowding", () => {
  const topbarCss = readFileSync(new URL("./styles/topbar.css", import.meta.url), "utf8");
  const drawerEditorCss = readFileSync(new URL("./styles/drawer-editor.css", import.meta.url), "utf8");

  // Topbar primary stage switch: compact 28px recessed track (#060608) + borderless #181820 slider + 22px buttons
  assert.match(topbarCss, /\.stage-mode-segmented\s*\{[^}]*background:\s*#060608;[^}]*border:\s*1px solid var\(--border-hairline\);/);
  assert.match(topbarCss, /\.stage-seg-slider\s*\{[^}]*background:\s*#181820;[^}]*border:\s*none;/);
  assert.match(topbarCss, /\.stage-seg-btn\s*\{[^}]*height:\s*22px;[^}]*line-height:\s*1;/);

  // Right drawer header tabs (#drawer-view-seg): frameless 26px strip tabs matching .pane-tab-bar
  assert.match(drawerEditorCss, /\.drawer-view-seg\s*\{[^}]*background:\s*transparent;[^}]*border:\s*none;[^}]*padding:\s*0;/);
  assert.match(drawerEditorCss, /\.drawer-seg-slider\s*\{[^}]*top:\s*0;[^}]*bottom:\s*0;[^}]*background:\s*#181820;/);
  assert.match(drawerEditorCss, /\.drawer-seg-btn\s*\{[^}]*height:\s*26px;[^}]*line-height:\s*1;/);
});

test("Unified cool Editorial Obsidian floating popovers and neutral sidebar triggers (PIT-49)", () => {
  const tokensCss = readFileSync(new URL("./styles/tokens.css", import.meta.url), "utf8");
  const drawerEditorCss = readFileSync(new URL("./styles/drawer-editor.css", import.meta.url), "utf8");
  const bottomDockCss = readFileSync(new URL("./styles/bottom-dock.css", import.meta.url), "utf8");
  const modalsCss = readFileSync(new URL("./styles/modals-and-plugins.css", import.meta.url), "utf8");
  const overviewCss = readFileSync(new URL("./styles/overview-and-hud.css", import.meta.url), "utf8");
  const sidebarCss = readFileSync(new URL("./styles/sidebar.css", import.meta.url), "utf8");
  const popoverTsx = readFileSync(new URL("./components/ui/popover.tsx", import.meta.url), "utf8");

  // 1. Canonical floating-surface & shadcn tokens in `tokens.css` use Cool Editorial Obsidian (never legacy warm brown)
  assert.match(tokensCss, /--surface-popover:\s*#0d0d12;/);
  assert.match(tokensCss, /--border-popover:\s*#23232c;/);
  assert.match(tokensCss, /--surface-well:\s*#060608;/);
  assert.match(tokensCss, /--border-well:\s*#1e1e26;/);
  assert.match(tokensCss, /--popover:\s*var\(--surface-popover\);/);
  assert.match(tokensCss, /--input:\s*var\(--surface-well\);/);
  assert.match(tokensCss, /--background:\s*#0b0b0e;/);
  assert.match(tokensCss, /--border:\s*#1f1f27;/);
  assert.match(tokensCss, /--muted:\s*#060608;/);
  assert.match(tokensCss, /--ring:\s*#30303d;/);
  const warmSurfacePattern = /#(?:1c1b19|262522|363430|242320|0f0f0e|a09d96)/i;
  assert.doesNotMatch(tokensCss, warmSurfacePattern, "tokens.css must not emit legacy warm-brown surface/border tokens");

  // 2. Every floating popover surface across the app uses `--surface-popover` / `#0d0d12` (zero warm brown)
  const extractRule = (css: string, selector: RegExp, label: string): string => {
    const m = css.match(selector);
    assert.ok(m?.[1], `${label} rule must exist`);
    return m[1];
  };
  const popoverRules: Array<[string, string]> = [
    [".source-extract-confirm-popover", extractRule(drawerEditorCss, /\.source-extract-confirm-popover\s*\{([^}]+)\}/, ".source-extract-confirm-popover")],
    [".whatif-confirm-popover", extractRule(bottomDockCss, /\.whatif-confirm-popover\s*\{([^}]+)\}/, ".whatif-confirm-popover")],
    [".timeline-hover-popover", extractRule(bottomDockCss, /\.timeline-hover-popover\s*\{([^}]+)\}/, ".timeline-hover-popover")],
    [".canvas-help-popover", extractRule(overviewCss, /\.canvas-help-popover\s*\{([^}]+)\}/, ".canvas-help-popover")],
  ];
  for (const [label, body] of popoverRules) {
    assert.match(body, /background:\s*(?:var\(--surface-popover\)|#0d0d12);/, `${label} uses cool --surface-popover`);
    assert.match(body, /border:\s*1px solid (?:var\(--border-popover\)|#23232c);/, `${label} uses cool --border-popover`);
    assert.doesNotMatch(body, warmSurfacePattern, `${label} avoids legacy warm-brown hexes`);
  }
  assert.ok(popoverTsx.includes("bg-popover") && popoverTsx.includes("border-(--border-popover)"), "Base UI PopoverContent matches cool obsidian");

  // 3. Dead legacy overlays/popovers stay removed so they cannot be resurrected
  assert.equal(modalsCss.includes(".ai-convert-confirm-popover"), false, "dead legacy .ai-convert-confirm-popover CSS is removed");
  assert.equal(modalsCss.includes(".ks-system-tray-popover"), false, "dead legacy .ks-system-tray-popover CSS is removed");
  assert.equal(modalsCss.includes(".ks-lightweight-mcp-hud"), false, "dead legacy .ks-lightweight-mcp-hud CSS is removed");

  // 4. Sidebar extraction triggers (`sources/` batch & row hover) share the standard Lucide `workflow`
  // (`mgc_workflow_line`) icon at 10.5px, stay borderless, and use a restrained indigo hover tint.
  const rowExtractRule = extractRule(sidebarCss, /\.tree-extract-action-btn\s*\{([^}]+)\}/, ".tree-extract-action-btn");
  assert.match(rowExtractRule, /border:\s*none;/);
  assert.match(rowExtractRule, /color:\s*#9aa7f5;/);
  assert.doesNotMatch(rowExtractRule, /#1d1c1a|#32302c/i);
  const rowExtractHover = extractRule(sidebarCss, /\.tree-extract-action-btn:hover\s*\{([^}]+)\}/, ".tree-extract-action-btn:hover");
  assert.match(rowExtractHover, /color:\s*#c7d2fe;/);
  assert.match(rowExtractHover, /rgba\(129,\s*140,\s*248,\s*0\.16\)/);
  assert.doesNotMatch(rowExtractHover, /box-shadow|#ffffff/i);
  const batchExtractRule = extractRule(sidebarCss, /\.tree-batch-extract-btn\s*\{([^}]+)\}/, ".tree-batch-extract-btn");
  assert.match(batchExtractRule, /border:\s*none;/);
  assert.match(batchExtractRule, /color:\s*#9aa7f5;/);
  assert.match(batchExtractRule, /margin-right:\s*5px;/);
  const batchExtractHover = extractRule(sidebarCss, /\.tree-batch-extract-btn:hover\s*\{([^}]+)\}/, ".tree-batch-extract-btn:hover");
  assert.match(batchExtractHover, /color:\s*#c7d2fe;/);
  assert.doesNotMatch(batchExtractHover, /box-shadow|#ffffff/i);
  const sidebarDocsTsx = readFileSync(new URL("./workbench/ui/SidebarDocsIsland.tsx", import.meta.url), "utf8");
  const sidebarExplorerTs = readFileSync(new URL("./workbench/sidebar/sidebarExplorer.ts", import.meta.url), "utf8");
  assert.equal(sidebarDocsTsx.includes('name="sparkles"'), false, "SidebarDocsIsland uses extractNodes instead of sparkles");
  assert.ok(sidebarDocsTsx.includes('name="extractNodes"'), "SidebarDocsIsland renders extractNodes icon");
  assert.equal(sidebarExplorerTs.includes('iconName: "sparkles"'), false, "sidebarExplorer context menu uses extractNodes instead of sparkles");
  const agentCss = readFileSync(new URL("./styles/agent.css", import.meta.url), "utf8");
  const userBubbleParaRule = extractRule(agentCss, /\.ap-bubble p\s*\{([^}]+)\}/, ".ap-bubble p");
  assert.match(userBubbleParaRule, /white-space:\s*pre-wrap;/);
});

test("Single-line ellipsis chips expose instant obsidian tooltips while multi-line status rows flow inline", async () => {
  const extractRule = (css: string, selector: RegExp, label: string): string => {
    const m = css.match(selector);
    assert.ok(m?.[1], `${label} rule must exist`);
    return m[1];
  };

  const agentCss = readFileSync(new URL("./styles/agent.css", import.meta.url), "utf8");
  const drawerEditorCss = readFileSync(new URL("./styles/drawer-editor.css", import.meta.url), "utf8");
  const nodeDetailCss = readFileSync(new URL("./styles/node-detail.css", import.meta.url), "utf8");
  const modalsCss = readFileSync(new URL("./styles/modals-and-plugins.css", import.meta.url), "utf8");
  const onboardingCss = readFileSync(new URL("./styles/onboarding.css", import.meta.url), "utf8");
  const overviewCss = readFileSync(new URL("./styles/overview-and-hud.css", import.meta.url), "utf8");

  // Group A: short-identifier chips/links stay strictly single-line with nowrap & ellipsis.
  const singleLineChips: Array<[string, string, RegExp]> = [
    [".ap-ref", agentCss, /\.ap-ref\s*\{([^}]+)\}/],
    [".ap-source-chip", agentCss, /\.ap-source-chip\s*\{([^}]+)\}/],
    [".source-return-btn, .smb-return-btn", drawerEditorCss, /\.source-return-btn,\s*\.smb-return-btn\s*\{([^}]+)\}/],
    [".smb-link-chip, .smb-source-chip", drawerEditorCss, /\.smb-link-chip,\s*\.smb-source-chip\s*\{([^}]+)\}/],
    [".ks-nd-location-btn", nodeDetailCss, /(?:^|\n)\s*\.ks-nd-location-btn\s*\{([^}]+)\}/],
    [".ks-plugin-kpi-label", modalsCss, /\.ks-plugin-kpi-label\s*\{([^}]+)\}/],
    [".ks-onb-env-chip", onboardingCss, /\.ks-onb-env-chip\s*\{([^}]+)\}/],
  ];
  for (const [label, css, re] of singleLineChips) {
    const body = extractRule(css, re, label);
    assert.match(body, /display:\s*inline-flex;/, `${label} stays inline-flex`);
    assert.match(body, /white-space:\s*nowrap;/, `${label} forbids wrapping`);
  }
  const apRefRule = extractRule(agentCss, /\.ap-ref\s*\{([^}]+)\}/, ".ap-ref");
  assert.match(apRefRule, /vertical-align:\s*middle;/, ".ap-ref aligns cleanly in prose");

  const ellipsisTargets: Array<[string, string, RegExp]> = [
    [".ap-ref-text", agentCss, /\.ap-ref-text\s*\{([^}]+)\}/],
    [".ap-source-chip > span", agentCss, /\.ap-source-chip\s*>\s*span\s*\{([^}]+)\}/],
    [".smb-link-chip / .smb-source-chip label", drawerEditorCss, /\.smb-link-chip\s*>\s*span:not\(\[data-slot="icon"\]\),\s*\.smb-source-chip\s*>\s*\.smb-chip-label\s*\{([^}]+)\}/],
    [".ks-nd-location-btn label", nodeDetailCss, /\.ks-nd-location-btn\s*>\s*span:not\(\[data-slot="icon"\]\)\s*\{([^}]+)\}/],
    [".ks-plugin-kpi-label text", modalsCss, /\.ks-plugin-kpi-label\s*>\s*span:not\(\.ks-icon\)\s*\{([^}]+)\}/],
    [".ks-onb-env-chip > span", onboardingCss, /\.ks-onb-env-chip\s*>\s*span\s*\{([^}]+)\}/],
  ];
  for (const [label, css, re] of ellipsisTargets) {
    const body = extractRule(css, re, label);
    assert.match(body, /text-overflow:\s*ellipsis;/, `${label} truncates with ellipsis`);
    assert.match(body, /white-space:\s*nowrap;/, `${label} stays single-line`);
  }

  // Group B: full-sentence/status rows flow inline so wrapped lines sit beneath the leading icon/dot.
  const multiLineBlockRows: Array<[string, string, RegExp]> = [
    [".ap-notice", agentCss, /\.ap-notice\s*\{([^}]+)\}/],
    [".ks-nd-origin-hint", nodeDetailCss, /\.ks-nd-origin-hint\s*\{([^}]+)\}/],
    [".ks-nd-meta-line", nodeDetailCss, /\.ks-nd-meta-line\s*\{([^}]+)\}/],
    [".ks-plugin-reason-row", modalsCss, /\.ks-plugin-reason-row\s*\{([^}]+)\}/],
    [".ks-onb-pillar", onboardingCss, /\.ks-onb-pillar\s*\{([^}]+)\}/],
  ];
  for (const [label, css, re] of multiLineBlockRows) {
    const body = extractRule(css, re, label);
    assert.match(body, /display:\s*block;/, `${label} flows as block`);
    assert.doesNotMatch(body, /display:\s*(?:inline-)?flex;/, `${label} avoids two-column flex`);
  }
  const multiLineInlineBlock: Array<[string, string, RegExp]> = [
    [".smb-badge", drawerEditorCss, /\.smb-badge\s*\{([^}]+)\}/],
    [".ks-onb-status-line", onboardingCss, /\.ks-onb-status-line\s*\{([^}]+)\}/],
  ];
  for (const [label, css, re] of multiLineInlineBlock) {
    const body = extractRule(css, re, label);
    assert.match(body, /display:\s*inline-block;/, `${label} flows as inline-block`);
    assert.doesNotMatch(body, /display:\s*(?:inline-)?flex;/, `${label} avoids two-column flex`);
  }
  assert.match(extractRule(drawerEditorCss, /\.smb-ext-dot\s*\{([^}]+)\}/, ".smb-ext-dot"), /display:\s*inline-block;/);
  assert.match(extractRule(onboardingCss, /\.ks-onb-status-line::before\s*\{([^}]+)\}/, ".ks-onb-status-line::before"), /display:\s*inline-block;/);

  // Instant HUD tooltip host & structured obsidian card styling.
  assert.ok(INDEX_HTML.includes('id="ks-hud-tooltip"'), "index.html mounts #ks-hud-tooltip");
  const hudTipRule = extractRule(overviewCss, /\.ks-hud-tooltip\s*\{([^}]+)\}/, ".ks-hud-tooltip");
  assert.match(hudTipRule, /background:\s*var\(--surface-popover\);/);
  assert.match(hudTipRule, /border:\s*1px solid var\(--border-popover\);/);
  assert.match(hudTipRule, /box-shadow:\s*var\(--shadow-popover\);/);
  assert.match(overviewCss, /\.ks-hud-tooltip\[data-layout="card"\]\s*\{[^}]*padding:\s*9px 11px;/);
  assert.match(overviewCss, /\.ks-ht-badge:not\(\.ks-status-chip\)\s*\{[^}]*border:\s*1px solid #23232c;/);
  assert.match(overviewCss, /\.ks-ht-foot\s*\{[^}]*border-top:\s*1px solid #1c1c23;/);
  const hudTipSection = overviewCss.slice(overviewCss.indexOf("/* ── Instant Editorial Obsidian HUD Tooltip"));
  assert.doesNotMatch(hudTipSection, /border-left\s*:/i, "HUD tooltip never uses left-border highlights");
  assert.doesNotMatch(hudTipSection, /gradient\(/i, "HUD tooltip never uses CSS gradients");
  assert.match(
    overviewCss,
    /\.ks-hud-tooltip\.visible\[data-interactive="true"\]\s*\{[^}]*pointer-events:\s*auto;/,
    "interactive HUD tooltip enables pointer-events",
  );
  assert.match(
    overviewCss,
    /\.ks-hud-tooltip\.visible\[data-interactive="true"\]\[data-placement="above"\]::after,\s*\.ks-hud-tooltip\.visible\[data-interactive="true"\]\[data-placement="below"\]::after/,
    "interactive HUD tooltip bridges hover gap",
  );
  assert.match(
    overviewCss,
    /\.ks-ht-meta-row\.is-link\s*\{[^}]*cursor:\s*pointer;/,
    "clickable tooltip meta row has pointer cursor",
  );
  assert.ok(overviewCss.includes(".ks-ht-meta-arrow"), "clickable tooltip row includes trailing chevron");
  const drawerSource = readFileSync(new URL("./workbench/editor/documentDrawer.ts", import.meta.url), "utf8");
  assert.ok(
    drawerSource.includes('"#ks-hud-tooltip"') && drawerSource.includes('closest("#ks-hud-tooltip")'),
    "temporary right drawer exempts #ks-hud-tooltip on mousedown and hover mouseleave",
  );

  // linkifyAgentRefs wraps every .ap-ref variant text in .ap-ref-text and sets data-ks-tooltip attributes.
  const { linkifyAgentRefs } = await import("./workbench/agent/agentRender.ts");
  const { wb } = await import("./workbench/core/state.ts");
  const prevSnap = wb.SNAP;
  try {
    wb.SNAP = {
      active_project_id: "proj-tip",
      active_branch_id: "main",
      projects: [{ project_id: "proj-tip", name: "Demo", mode: "adr_architect", case_count: 1 }],
      vault_files: [{ id: "01-case", rel_path: "cases/01-case.md", title: "Case", kind: "case" }],
      scene: {
        nodes: [
          {
            node_id: "#f-1",
            branch_id: "main",
            case_id: "01-case",
            kind: "evidence",
            class: "evidence",
            status: "active",
            content: "立项前提假说（形成于穿透核查之前）",
            line_number: 10,
            sources: [],
          },
        ],
        edges: [],
      },
    } as any;
    const html = linkifyAgentRefs(
      "<p><code>#f-1</code> <code>sources/2025-q3-bridge-loan.md</code> <code>what-if/alt</code> <code>@2025-09-01</code> <strong>@Alice</strong></p>",
    );
    assert.ok(html.includes('data-ref-node="f-1"') && html.includes('data-ks-tooltip-mode="always"'));
    assert.ok(html.includes('data-ref-doc="sources/2025-q3-bridge-loan.md"') && html.includes('data-ks-tooltip="sources/2025-q3-bridge-loan.md"'));
    assert.ok(html.includes('data-ref-branch="what-if/alt"') && html.includes('<span class="ap-ref-text">what-if/alt</span>'));
    assert.ok(html.includes('data-ref-date="2025-09-01"') && html.includes('<span class="ap-ref-text">2025-09-01</span>'));
    assert.ok(html.includes('data-ref-entity="Alice"') && html.includes('<span class="ap-ref-text">@Alice</span>'));
    assert.equal((html.match(/class="ap-ref-text"/g) ?? []).length, 5);
  } finally {
    wb.SNAP = prevSnap;
  }
});

test("Sidebar Mutations merges Activity features cleanly, obeys Editorial Obsidian CSS rules, and removes Agent Activity subview", async () => {
  const { I18N } = await import("./browserEntry.ts");
  const agentCss = readFileSync(new URL("./styles/agent.css", import.meta.url), "utf8");
  const sidebarCss = readFileSync(new URL("./styles/sidebar.css", import.meta.url), "utf8");

  assert.doesNotMatch(agentCss, /\.ap-activity\b|data-agent-subview/, "Agent Activity CSS is removed");

  const mutStart = sidebarCss.indexOf("/* ── Mutation Log Panel inside Left Sidebar (`data-tab-panel=\"mutations\"`) ── */");
  const mutEnd = sidebarCss.indexOf("/* ── Item 1: Instant Floating Custom Tooltip for Left Sidebar Items");
  assert.ok(mutStart >= 0 && mutEnd > mutStart);
  const mutCssSlice = sidebarCss.slice(mutStart, mutEnd);
  assert.doesNotMatch(mutCssSlice, /border-left\s*:/i, "Sidebar mutations CSS uses zero left-border highlights");
  assert.doesNotMatch(mutCssSlice, /99px|999px/, "Sidebar mutations CSS avoids stadium pills");
  assert.doesNotMatch(mutCssSlice, /\.mut-toggle-latest\b/, "Header raw latest channel readout stays removed");
  for (const op of [
    "upsert",
    "edit",
    "extract",
    "distill",
    "revalidate",
    "promote",
    "invalidate",
    "discard",
  ]) {
    assert.match(
      mutCssSlice,
      new RegExp(`\\.mutation-card\\[data-mut-op="${op}"\\]\\s+\\.mut-op-icon`),
      `Sidebar mutations operation "${op}" icon keeps a semantic color rule`,
    );
  }
  assert.match(
    mutCssSlice,
    /\.mutation-card\.is-undone\[data-mut-op\]\s+\.mut-op-icon/,
    "Undone mutation icons override active operation colors with muted tint",
  );

  for (const key of [
    "sidebar.mutFilterLocal",
    "sidebar.mutationsEmpty",
    "agent.activityFilterAll",
    "agent.activityFilterEmpty",
    "agent.activityShowAll",
    "agent.activityFocus",
    "agent.activityDiscuss",
    "agent.activityClear",
    "agent.activityClearedToast",
    "agent.undone",
    "confirm.clearMutationsTitle",
    "confirm.clearMutationsDesc",
    "confirm.clearMutationsBadge",
    "confirm.clearMutationsConfirmBtn",
  ]) {
    assert.ok(I18N.zh[key] && I18N.en[key], `${key} localized in both zh and en`);
  }
});

test("copy alignment: brand tagline, secret-store paths, inspector labels, and index.html tooltips stay synchronized", () => {
  assert.equal(I18N.en["settings.aboutTagline"], "You capture ideas. Your agent connects them. Explore together.");
  assert.equal(I18N.zh["settings.aboutTagline"], "你记录想法，Agent 建立关联，一起探索。");

  for (const [langCode, dict] of Object.entries(I18N)) {
    const joined = Object.values(dict).join("\n");
    for (const staleFragment of [
      "0600 ~/.keystave/config.toml",
      "法庭指标",
      "court metrics",
    ]) {
      assert.equal(
        joined.includes(staleFragment),
        false,
        `Expected I18N.${langCode} not to contain stale fragment "${staleFragment}"`,
      );
    }
  }

  for (const key of [
    "top.newProjectTip",
    "top.switchProjectTip",
    "inspector.kindLabel",
    "inspector.maturityLabel",
    "inspector.maturityDraft",
    "inspector.maturityWorking",
    "inspector.maturitySettled",
    "inspector.foldedLabel",
    "settings.trayBadgeStale",
  ]) {
    const zh = I18N.zh[key] ?? "";
    assert.ok(zh.length > 0, `Expected non-empty I18N.zh["${key}"]`);
    assert.ok(
      !/[()（）]/.test(zh),
      `I18N.zh["${key}"] must not contain bilingual parentheticals: ${zh}`,
    );
  }

  // New-project action is tucked inside the `#project-select` dropdown menu rather than a standalone topbar button.
  assert.doesNotMatch(
    INDEX_HTML,
    /<button[^>]*id="new-project-btn"[^>]*>/,
    "Expected standalone #new-project-btn to be moved out of index.html into #project-select menu",
  );

  for (const [tagName, elId, i18nKey] of [
    ["select", "project-select", "top.switchProjectTip"],
    ["button", "stage-toggle-canvas", "top.stageCanvas"],
  ] as const) {
    const match = INDEX_HTML.match(new RegExp(`<${tagName}[^>]*id="${elId}"[^>]*>`));
    assert.ok(match, `Expected #${elId} in index.html`);
    const tag = match[0]!;
    assert.match(tag, new RegExp(`data-i18n-title="${i18nKey}"`));
    const titleMatch = tag.match(/\stitle="([^"]*)"/);
    assert.ok(titleMatch, `Expected title on #${elId}`);
    assert.ok(
      !/[()（）]/.test(titleMatch[1]!),
      `#${elId} title must not contain bilingual parentheticals: ${titleMatch[1]}`,
    );
  }
});

test("Global 4px flush scrollbars avoid WebKit/Chromium scrollbar-width conflicts and edge clipping (PIT-51)", () => {
  const stylesDir = new URL("./styles/", import.meta.url);
  const styleFiles = readdirSync(stylesDir)
    .filter((name) => name.endsWith(".css"))
    .sort();
  const readStyle = (name: string) => readFileSync(new URL(`./styles/${name}`, import.meta.url), "utf8");

  const tokensCss = readStyle("tokens.css").replace(/\/\*[\s\S]*?\*\//g, "");
  const supportsMarker = "@supports not selector(::-webkit-scrollbar)";
  const supportsIdx = tokensCss.indexOf(supportsMarker);
  assert.ok(supportsIdx >= 0, "tokens.css gates standard scrollbar-width/color behind @supports not selector(::-webkit-scrollbar)");

  // Find matching closing brace of the `@layer base` block and `@supports` block inside tokens.css
  const findBlockEnd = (src: string, openBraceIdx: number): number => {
    let depth = 0;
    for (let i = openBraceIdx; i < src.length; i++) {
      if (src[i] === "{") depth++;
      else if (src[i] === "}" && --depth === 0) return i;
    }
    return -1;
  };
  const layerStart = tokensCss.indexOf("@layer base");
  const layerOpen = tokensCss.indexOf("{", layerStart);
  const layerEnd = findBlockEnd(tokensCss, layerOpen);
  const supportsOpen = tokensCss.indexOf("{", supportsIdx);
  const supportsEnd = findBlockEnd(tokensCss, supportsOpen);
  assert.ok(layerStart >= 0 && layerEnd > layerStart, "tokens.css keeps @layer base block");
  assert.ok(supportsOpen > layerOpen && supportsEnd < layerEnd, "standard scrollbar fallback stays inside @layer base");

  const tokensOutsideSupports = tokensCss.slice(0, supportsIdx) + tokensCss.slice(supportsEnd + 1);
  assert.doesNotMatch(
    tokensOutsideSupports,
    /\bscrollbar-(?:width|color)\s*:/,
    "tokens.css must not emit standard scrollbar-width/color outside @supports not selector(::-webkit-scrollbar)",
  );
  const tokensInsideSupports = tokensCss.slice(supportsOpen + 1, supportsEnd);
  assert.match(tokensInsideSupports, /scrollbar-width:\s*thin;/);
  assert.match(tokensInsideSupports, /scrollbar-color:\s*rgba\(255,\s*255,\s*255,\s*0\.08\)\s*transparent;/);

  const tokensAfterLayer = tokensCss.slice(layerEnd + 1);
  assert.match(
    tokensAfterLayer,
    /\*::-webkit-scrollbar\s*\{\s*width:\s*4px;\s*height:\s*4px;/,
    "tokens.css defines unlayered 4px *::-webkit-scrollbar outside @layer base",
  );

  for (const name of styleFiles) {
    const css = readStyle(name).replace(/\/\*[\s\S]*?\*\//g, "");
    if (name !== "tokens.css") {
      assert.doesNotMatch(
        css,
        /\bscrollbar-width\s*:(?!\s*none\b)/,
        `${name} must not set scrollbar-width other than none (would override WebKit/Chromium ::-webkit-scrollbar)`,
      );
      assert.doesNotMatch(
        css,
        /\bscrollbar-color\s*:/,
        `${name} must not set scrollbar-color directly`,
      );
    }

    for (const match of css.matchAll(/([^{};]+)\{([^{}]*\bscrollbar-width\s*:\s*none\s*;[^{}]*)\}/g)) {
      const selectors = match[1]!
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      for (const selector of selectors) {
        assert.ok(
          css.includes(`${selector}::-webkit-scrollbar`),
          `${name}: selector "${selector}" hides scrollbar-width: none without a paired ${selector}::-webkit-scrollbar rule`,
        );
      }
    }
  }

  const drawerEditorCss = readStyle("drawer-editor.css");
  assert.match(
    drawerEditorCss,
    /\.unified-main-stage\[data-stage-mode="preview"\]\s+\.drawer-head,\s*\.unified-main-stage\[data-stage-mode="preview"\]\s+\.drawer-full-body,\s*\.unified-main-stage\[data-stage-mode="canvas"\]\s+\.drawer-head,\s*\.unified-main-stage\[data-stage-mode="canvas"\]\s+\.drawer-full-body\s*\{[^}]*width:\s*100%;[^}]*min-width:\s*calc\(var\(--drawer-w,\s*560px\)\s*-\s*1px\);[^}]*max-width:\s*none;/,
    "right drawer keeps width: 100% with min-width: calc(var(--drawer-w, 560px) - 1px) across preview/canvas so scrollbars are not clipped and transitions never leave a black gap",
  );

  const agentCss = readStyle("agent.css");
  assert.match(
    agentCss,
    /\.ap-conv-menu\s*\{[^}]*padding:\s*4px 0;/,
    ".ap-conv-menu omits horizontal container padding so .ap-conv-list scrollbar hugs the right border",
  );
  assert.match(
    agentCss,
    /\.ap-conv-list\s*\{[^}]*padding:\s*0 4px;/,
    ".ap-conv-list carries the 4px horizontal row inset inside its scroll viewport",
  );
});

test("Top stage tab switch transitions #ks-editor-pane width from current position without flex-basis reset or flash (PIT-52)", () => {
  const drawerEditorCss = readFileSync(new URL("./styles/drawer-editor.css", import.meta.url), "utf8");
  const canvasStageCss = readFileSync(new URL("./styles/canvas-stage.css", import.meta.url), "utf8");

  const extractRule = (css: string, selector: RegExp, label: string): string => {
    const m = css.match(selector);
    assert.ok(m?.[1], `${label} rule must exist`);
    return m[1];
  };

  // 1. `.ks-editor-pane` keeps constant `flex: 0 0 auto` and `margin-left: 0` with one unified width/border/opacity transition.
  const basePane = extractRule(drawerEditorCss, /(?:^|\n)\s*\.ks-editor-pane\s*\{([^}]+)\}/, ".ks-editor-pane");
  assert.match(basePane, /flex:\s*0 0 auto;/);
  assert.match(basePane, /margin-left:\s*0;/);
  assert.match(basePane, /transition:[\s\S]*width\s+var\(--dur-drawer\) var\(--ease-spatial\)/);
  assert.match(WORKBENCH_CSS, /--dur-drawer:\s*240ms;/);
  assert.match(WORKBENCH_CSS, /--ease-spatial:\s*cubic-bezier\(0\.22, 1, 0\.36, 1\);/);
  assert.match(basePane, /transition:[\s\S]*border-color\s+0\.2s ease/);
  assert.match(basePane, /transition:[\s\S]*opacity\s+0\.2s ease/);

  // 2. Preview mode never switches to `flex: 1` or `margin-left` (pinned sidebar subtracts from width instead).
  const previewPane = extractRule(
    drawerEditorCss,
    /\.unified-main-stage\[data-stage-mode="preview"\]\s+\.ks-editor-pane\s*\{([^}]+)\}/,
    "preview .ks-editor-pane",
  );
  assert.doesNotMatch(previewPane, /\bflex\s*:/);
  assert.doesNotMatch(previewPane, /\bmargin-left\s*:/);
  assert.doesNotMatch(previewPane, /\btransition\s*:/);

  const pinnedPreviewPane = extractRule(
    drawerEditorCss,
    /\.ks-workspace\[data-sidebar-state="pinned"\]\s+\.unified-main-stage\[data-stage-mode="preview"\]\s+\.ks-editor-pane\s*\{([^}]+)\}/,
    "pinned preview .ks-editor-pane",
  );
  assert.match(pinnedPreviewPane, /width:\s*calc\(100% - var\(--sidebar-width\)\);/);
  assert.doesNotMatch(pinnedPreviewPane, /\bmargin-left\s*:/);

  // 3. Canvas mode and closed state never override `flex` / `flex-basis` or replace the transition list.
  const canvasPane = extractRule(
    drawerEditorCss,
    /\.unified-main-stage\[data-stage-mode="canvas"\]\s+\.ks-editor-pane\s*\{([^}]+)\}/,
    "canvas .ks-editor-pane",
  );
  assert.doesNotMatch(canvasPane, /\bflex(?:-basis)?\s*:/);
  assert.doesNotMatch(canvasPane, /\btransition\s*:/);

  const closedCanvasPane = extractRule(
    drawerEditorCss,
    /\.unified-main-stage\[data-stage-mode="canvas"\]\s+\.ks-editor-pane\[data-drawer-state="closed"\]\s*\{([^}]+)\}/,
    "closed canvas .ks-editor-pane",
  );
  assert.match(closedCanvasPane, /width:\s*0px;/);
  assert.doesNotMatch(closedCanvasPane, /\bflex(?:-basis)?\s*:/);

  // 4. `.ks-graph-pane` stays flex-sized in preview mode so `.ks-editor-pane` animates continuously from the right edge.
  const previewGraphPane = extractRule(
    canvasStageCss,
    /\.unified-main-stage\[data-stage-mode="preview"\]\s+\.ks-graph-pane\s*\{([^}]+)\}/,
    "preview .ks-graph-pane",
  );
  assert.doesNotMatch(previewGraphPane, /\bflex(?:-basis)?\s*:/);
  assert.doesNotMatch(previewGraphPane, /\bwidth\s*:/);

  // 5. Inner `.drawer-head` and `.drawer-full-body` share `width: 100%; min-width: calc(var(--drawer-w, 560px) - 1px); max-width: none;`.
  const sharedDrawerBody = extractRule(
    drawerEditorCss,
    /\.unified-main-stage\[data-stage-mode="preview"\]\s+\.drawer-head,\s*\.unified-main-stage\[data-stage-mode="preview"\]\s+\.drawer-full-body,\s*\.unified-main-stage\[data-stage-mode="canvas"\]\s+\.drawer-head,\s*\.unified-main-stage\[data-stage-mode="canvas"\]\s+\.drawer-full-body\s*\{([^}]+)\}/,
    "shared preview/canvas .drawer-head/.drawer-full-body",
  );
  assert.match(sharedDrawerBody, /width:\s*100%;/);
  assert.match(sharedDrawerBody, /min-width:\s*calc\(var\(--drawer-w,\s*560px\)\s*-\s*1px\);/);
  assert.match(sharedDrawerBody, /max-width:\s*none;/);
});

test("agent empty state uses a centered 680px reading column and single-column hairline rows on wide screens", () => {
  const agentCss = readFileSync(new URL("./styles/agent.css", import.meta.url), "utf8");
  const drawerEditorCss = readFileSync(new URL("./styles/drawer-editor.css", import.meta.url), "utf8");
  const agentRenderSrc = readFileSync(new URL("./workbench/agent/agentRender.ts", import.meta.url), "utf8");

  const emptyRule = agentCss.match(/\.ap-empty\s*\{([^}]+)\}/)?.[1] ?? "";
  assert.match(emptyRule, /margin:\s*auto;/);
  assert.match(emptyRule, /width:\s*100%;/);
  assert.match(emptyRule, /max-width:\s*680px;/);

  assert.match(agentCss, /\.ap-empty-head\s*\{/);

  const suggestIconRule = agentCss.match(/\.ap-suggest > svg\s*\{([^}]+)\}/)?.[1] ?? "";
  assert.match(suggestIconRule, /width:\s*14px;/);
  assert.match(suggestIconRule, /height:\s*14px;/);

  const onboardCardRule = agentCss.match(/\.ap-onboard-card\s*\{([^}]+)\}/)?.[1] ?? "";
  assert.doesNotMatch(onboardCardRule, /max-width:/);

  assert.doesNotMatch(
    drawerEditorCss,
    /\.ap-suggest-list\s*\{[^}]*(?:display:\s*grid|auto-fit)/,
    "preview mode must not split hairline suggestion rows into a multi-column grid",
  );

  const populatedSection = agentRenderSrc.slice(agentRenderSrc.indexOf('return `<div class="ap-empty">\n    <div class="ap-empty-head">'));
  assert.ok(populatedSection.includes('class="ap-empty-head"'));
  assert.match(agentRenderSrc, /class="ap-suggest"[^>]*data-ks-tooltip-mode="overflow"/);
});

test("deriveAsciiWhatIfSlug allocates unique scenario-N slugs for non-ASCII titles and deduplicates ASCII slugs", async () => {
  const { deriveAsciiWhatIfSlug } = await import("./diffAndWhatIf.ts");
  assert.equal(deriveAsciiWhatIfSlug("供应商延期压测", ["main"]), "scenario-1");
  assert.equal(
    deriveAsciiWhatIfSlug("备选方案", ["main", "what-if/scenario-1"]),
    "scenario-2",
  );
  assert.equal(deriveAsciiWhatIfSlug("Escrow Guard!", ["main"]), "escrow-guard");
  assert.equal(
    deriveAsciiWhatIfSlug("Escrow Guard!", ["main", "what-if/escrow-guard"]),
    "escrow-guard-2",
  );
});

test("what-if clones keep same-ID steps and their edges on the canvas after a sibling promotion", async () => {
  const { filterAndOverlayCounterfactualScene, resolveWhatIfBranchesByPivot } =
    await import("./diffAndWhatIf.ts");
  const branch = "what-if/copy";
  const main = ["base", "pivot", "premise", "decision"].map((node_id) => ({
    node_id, branch_id: "main", content: node_id, status: "active", is_branch_step: false,
  }));
  const nodes = [...main, ...main.map((n, i) => ({
    ...n, branch_id: branch, is_branch_step: i >= 2,
    content: i === 3 ? "edited decision" : n.content,
    status: i === 3 ? "falsified" : n.status,
  }))];
  const links = [
    { source_id: "base", target_id: "pivot", relation: "SUPPORTS" },
    { source_id: "pivot", target_id: "premise", relation: "CAUSES" },
    { source_id: "decision", target_id: "premise", relation: "DEPENDS_ON" },
  ];
  const edges = ["main", branch].flatMap((branch_id) => links.map((e) => ({ ...e, branch_id })));
  for (const all of [false, true]) {
    const result = filterAndOverlayCounterfactualScene(nodes, edges, all ? "main" : branch, all);
    assert.deepEqual(result.renderableNodes, [...main, ...nodes.slice(-2)]);
    assert.deepEqual(result.renderableEdges, [...edges.slice(0, 3), ...edges.slice(-2)]);
    assert.equal(result.counterfactualMainStatusOverrides.size, 0);
    assert.equal(result.simulatedFalsifiedCount, 0);
  }
  assert.equal(resolveWhatIfBranchesByPivot([branch], undefined, nodes).details[0].node_count, 2);
});

test("what-if previews use host IDs and remapped references even when no steps are drawable", async () => {
  const { computeWhatIfBranchImpactSummary } = await import("./diffAndWhatIf.ts");
  const branchId = "what-if/copy";
  const base = {
    branchId, detail: { branch_id: branchId, case_id: "base" }, nodes: [], edges: [],
    steps: [
      { node_id: "shared", promoted_id: "w-promoted-02", kind: "note", content: "shared premise",
        references: [{ relation: "CAUSES", target_id: "pivot" }] },
      { node_id: "next", promoted_id: "w-promoted-03", kind: "decision", content: "edited decision",
        references: [{ relation: "CAUSES", target_id: "shared" }, { relation: "LINKS", target_id: "w-promoted-01" }] },
    ],
  };
  const promoted = computeWhatIfBranchImpactSummary({ ...base, action: "promote" });
  assert.equal(promoted.targetRelPath, "cases/base.md");
  assert.deepEqual(promoted.addedNodes, [
    { nodeId: "w-promoted-02", kind: "note", content: "shared premise", relationSummary: "<- #pivot" },
    { nodeId: "w-promoted-03", kind: "decision", content: "edited decision",
      relationSummary: "<- #w-promoted-02, links #w-promoted-01" },
  ]);
  const discarded = computeWhatIfBranchImpactSummary({ ...base, action: "discard" });
  assert.deepEqual(discarded.addedNodes.map((n) => n.nodeId), ["shared", "next"]);
  assert.equal(discarded.addedNodes[1].relationSummary, "<- #shared, links #w-promoted-01");
});

test("computeWhatIfBranchImpactSummary and computeAllWhatIfBranchMetrics report added nodes and simulated cascade counts", async () => {
  const { computeAllWhatIfBranchMetrics, computeWhatIfBranchImpactSummary } = await import(
    "./diffAndWhatIf.ts"
  );
  const nodes = [
    { node_id: "#d-1", branch_id: "main", case_id: "c1", kind: "decision", status: "active", content: "Original plan" },
    { node_id: "#o-1", branch_id: "main", case_id: "c1", kind: "outcome", status: "active", content: "Projected outcome" },
    { node_id: "#d-1", branch_id: "what-if/stress", case_id: "c1", kind: "decision", status: "falsified", content: "Original plan" },
    { node_id: "#o-1", branch_id: "what-if/stress", case_id: "c1", kind: "outcome", status: "stale", content: "Projected outcome" },
    { node_id: "#w-1", branch_id: "what-if/stress", case_id: "c1", kind: "note", status: "active", content: "Pivot stress premise" },
    { node_id: "#w-2", branch_id: "what-if/alt", case_id: "c1", kind: "decision", status: "active", content: "Additive buffer step" },
  ];
  const edges = [
    { source_id: "#w-1", target_id: "#d-1", relation: "FALSIFIES", branch_id: "what-if/stress" },
    { source_id: "#d-1", target_id: "#w-2", relation: "CAUSES", branch_id: "what-if/alt" },
  ];
  const details = [
    { branch_id: "what-if/stress", case_id: "c1", title: "Stress Test", node_count: 1, baseline_changed: false },
    { branch_id: "what-if/alt", case_id: "c1", title: "Additive Buffer", node_count: 1, baseline_changed: true },
  ];

  const impact = computeWhatIfBranchImpactSummary({
    branchId: "what-if/stress",
    detail: details[0],
    nodes,
    edges,
  });
  assert.equal(impact.targetRelPath, "cases/c1.md");
  assert.deepEqual(impact.simulatedFalsifiedIds, ["d-1"]);
  assert.deepEqual(impact.simulatedStaleIds, ["o-1"]);
  assert.equal(impact.addedNodes.length, 1);
  assert.equal(impact.addedNodes[0].relationSummary, "! #d-1");

  const metricsMap = computeAllWhatIfBranchMetrics(details, nodes, edges);
  assert.deepEqual(metricsMap.get("what-if/stress"), {
    branchId: "what-if/stress",
    nodeCount: 1,
    falsifiedCount: 1,
    staleCount: 1,
    baselineChanged: false,
  });
  assert.deepEqual(metricsMap.get("what-if/alt"), {
    branchId: "what-if/alt",
    nodeCount: 1,
    falsifiedCount: 0,
    staleCount: 0,
    baselineChanged: true,
  });
});

test("Bottom dock What-If buttons use borderless surface-tint hovers and replace sparkles with robot icon", () => {
  const bottomDockCss = readFileSync(new URL("./styles/bottom-dock.css", import.meta.url), "utf8");
  const whatIfDockTsx = readFileSync(
    new URL("./workbench/ui/WhatIfDockIsland.tsx", import.meta.url),
    "utf8",
  );

  assert.equal(
    whatIfDockTsx.includes('name="sparkles"'),
    false,
    "WhatIfDockIsland must never use the sparkles icon",
  );
  assert.ok(
    whatIfDockTsx.includes('name="robot"'),
    "WhatIfDockIsland empty-state AI button should use the built-in robot icon",
  );

  const extractRule = (selector: RegExp, label: string): string => {
    const m = bottomDockCss.match(selector);
    assert.ok(m?.[1], `${label} rule must exist`);
    return m[1];
  };

  const borderlessHoverRules: Array<[string, RegExp]> = [
    [".whatif-new-btn:hover", /\.whatif-new-btn:hover\s*\{([^}]+)\}/],
    [".whatif-empty-btn:hover:not(:disabled)", /\.whatif-empty-btn:hover:not\(:disabled\)\s*\{([^}]+)\}/],
    [
      ".whatif-empty-btn.is-primary:hover:not(:disabled)",
      /\.whatif-empty-btn\.is-primary:hover:not\(:disabled\)\s*\{([^}]+)\}/,
    ],
    [
      ".whatif-action-btn:hover:not(:disabled)",
      /\.whatif-action-btn:hover:not\(:disabled\)\s*\{([^}]+)\}/,
    ],
    [
      ".whatif-action-btn.step:hover:not(:disabled)",
      /\.whatif-action-btn\.step:hover:not\(:disabled\)\s*\{([^}]+)\}/,
    ],
    [
      ".whatif-action-btn.promote:hover:not(:disabled)",
      /\.whatif-action-btn\.promote:hover:not\(:disabled\)\s*\{([^}]+)\}/,
    ],
    [
      ".whatif-action-btn.discard:hover:not(:disabled)",
      /\.whatif-action-btn\.discard:hover:not\(:disabled\)\s*\{([^}]+)\}/,
    ],
  ];

  for (const [label, pattern] of borderlessHoverRules) {
    const rule = extractRule(pattern, label);
    assert.match(rule, /border-color:\s*transparent;/, `${label} must keep border-color: transparent`);
  }
});

test("Bottom dock uses neutral tab accents, compact metric chips, and equal timeline/What-If content heights", () => {
  const bottomDockCss = readFileSync(new URL("./styles/bottom-dock.css", import.meta.url), "utf8");
  const pluginCss = readFileSync(new URL("./styles/modals-and-plugins.css", import.meta.url), "utf8");

  const slider = bottomDockCss.match(/\.aeon-dock-tab-slider\s*\{([^}]+)\}/)?.[1] ?? "";
  assert.match(slider, /background:\s*var\(--surface-hover-pill\);/);
  assert.match(slider, /border:\s*1px solid var\(--border-hover-pill\);/);
  assert.match(slider, /transform var\(--dur-tab-slider\) var\(--ease-spatial\)/);
  assert.match(slider, /width var\(--dur-tab-slider\) var\(--ease-spatial\)/);
  assert.match(bottomDockCss, /\.aeon-dock-tab-btn\.active\s*\{[^}]*color:\s*var\(--text-primary\);/);
  assert.doesNotMatch(pluginCss, /\.aeon-dock-tab-(?:badge|btn)/, "plugin tabs inherit the core dock styles");
  assert.match(INDEX_HTML, /class="aeon-dock-tab-badge" id="whatif-tab-count-pill" hidden/);
  const badge = bottomDockCss.match(/\.aeon-dock-tab-badge\s*\{([^}]+)\}/)?.[1] ?? "";
  assert.match(badge, /font:.*var\(--fs-2xs\).*var\(--font-mono\)/);
  assert.match(badge, /border: 1px solid var\(--border-control\)/);
  assert.match(badge, /border-radius: var\(--radius-badge\)/);
  assert.match(badge, /background: transparent/);
  assert.match(badge, /color: var\(--text-muted\)/);

  const metricPill = bottomDockCss.match(/\.tl-metric-pill\s*\{([^}]+)\}/)?.[1] ?? "";
  assert.match(metricPill, /display:\s*inline-flex;/);
  assert.match(metricPill, /min-height:\s*22px;/);
  assert.match(metricPill, /background:\s*var\(--surface-control\);/);
  assert.match(metricPill, /border:\s*1px solid var\(--border-control\);/);
  assert.match(
    bottomDockCss,
    /\.tl-metric-pill\.restored-active\s*\{[^}]*background:\s*var\(--surface-active-wash\);[^}]*border-color:\s*var\(--border-active-wash\);/,
  );

  assert.match(
    bottomDockCss,
    /#bottom-dock-panel-whatif\s*\{[^}]*height:\s*66px;[^}]*min-height:\s*66px;[^}]*max-height:\s*66px;/,
    "What-If panel must match the timeline panel height",
  );
  assert.match(
    bottomDockCss,
    /#bottom-dock-panel-whatif \.whatif-transport-group,[\s\S]*?#bottom-dock-panel-whatif \.whatif-branches-well\s*\{[^}]*height:\s*52px;[^}]*min-height:\s*52px;[^}]*max-height:\s*52px;/,
    "What-If controls must match the timeline content well height",
  );
  assert.match(
    bottomDockCss,
    /#bottom-dock-panel-whatif \.whatif-branch-card\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*row;[^}]*align-items:\s*center;/,
    "compact What-If cards must keep the branch actions in a non-overlapping row",
  );
  assert.match(
    bottomDockCss,
    /#bottom-dock-panel-whatif \.whatif-branch-card\.active\s*\{[^}]*background:\s*var\(--surface-active-wash\);/,
    "active What-If cards must use a neutral surface wash",
  );
});
