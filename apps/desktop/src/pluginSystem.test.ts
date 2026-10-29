import assert from "node:assert/strict";
import test from "node:test";
import {
  type PluginHostEnvironment,
  KeystavePluginHost,
  computeSnapshotCacheSignature,
  computeSnapshotStructuralHash,
  createBuiltinCorePlugins,
  createDemoUrlCausalHeatmapPlugin,
  createRiskRadarExtensionPlugin,
  defineKeystavePlugin,
  escapePluginHtml,
  evaluatePluginSourceCode,
  evaluateSceneNodeDegrees,
  evaluateSceneRiskAssessments,
  formatPluginAgentMarkdownToHtml,
  getOrBuildVaultGraphIndex,
} from "./pluginSystem.ts";
import { KeystavePiAgentRuntime } from "./piAgentRuntime.ts";
import {
  applyLanguage,
  buildSlashPopoverItems,
  cycleSpatialLayoutAlgorithm,
  getLayoutDisplayLabel,
  getNodeTemporalPulseState,
  initKeystavePluginSystem,
  setSpatialLayoutAlgorithm,
} from "./browserEntry.ts";
import {
  scanKeystaveLineTokens,
  setDynamicEditorTokenRules,
} from "./codemirrorKeystavePlugin.ts";
import type { NodeSpatialLayout, WorkbenchSnapshot } from "./types.ts";

function createMockSnapshot(): WorkbenchSnapshot {
  const nodeA: NodeSpatialLayout = {
    node_id: "#node-alpha",
    branch_id: "main",
    case_id: "case-alpha",
    track: "market",
    layer: 1,
    node_type: "event",
    status: "active",
    mesh_shape: "box",
    event_time: "2026-03-01",
    recorded_at: "2026-03-01T10:00:00Z",
    invalidated_at: null,
    content: "Customer churn increased by 14% due to pricing adjustments. @source: sources/survey.md#L10-L25",
    line_number: 12,
    sources: ["sources/survey.md#L10-L25"],
    pos_2d: { x: 100, y: 100, z: 0 },
    pos_2_5d: { x: 100, y: 100, z: 0 },
    pos_3d: { x: 100, y: 100, z: 0 },
  };

  const nodeB: NodeSpatialLayout = {
    node_id: "#node-beta",
    branch_id: "main",
    case_id: "case-alpha",
    track: "market",
    layer: 2,
    node_type: "decision",
    status: "falsified",
    mesh_shape: "cylinder",
    event_time: "2026-03-05",
    recorded_at: "2026-03-05T12:00:00Z",
    invalidated_at: "2026-03-10T08:00:00Z",
    content: "Revert legacy tier pricing across standard plans",
    line_number: 24,
    sources: [],
    pos_2d: { x: 300, y: 100, z: 0 },
    pos_2_5d: { x: 300, y: 100, z: 0 },
    pos_3d: { x: 300, y: 100, z: 0 },
  };

  return {
    active_project_id: "proj-mock",
    projects: [
      {
        project_id: "proj-mock",
        name: "Mock Project",
        mode: "general",
        description: "Test",
        case_count: 1,
        node_count: 2,
        edge_count: 1,
      },
    ],
    active_dimension: "2d",
    active_theme_id: "maquette",
    active_branch_id: "main",
    show_what_if_overlay: false,
    scrubber_timestamp: null,
    highlighted_entity: null,
    active_file_path: "cases/case-alpha.md",
    active_file_content: "# Case Alpha\n",
    vault_files: [{ rel_path: "cases/case-alpha.md", id: "case-alpha", title: "Case Alpha", kind: "case" }],
    entity_names: ["pricing"],
    overview: {
      total_cases: 1,
      active_nodes: 1,
      falsified_nodes: 1,
      stale_nodes: 0,
      total_edges: 1,
      total_principles: 0,
      branches: ["main"],
      recent_mutations: [],
    },
    scene: {
      nodes: [nodeA, nodeB],
      edges: [
        {
          source_id: "node-alpha",
          target_id: "node-beta",
          branch_id: "main",
          polarity: "causes",
          relation: "causes",
        },
      ],
    },
  };
}

function createMockEnvironment(snap: WorkbenchSnapshot): PluginHostEnvironment {
  let lang: "zh" | "en" = "zh";
  const selectedNodeIds: string[] = ["node-alpha"];
  let spotlight: Set<string> | null = null;

  return {
    getSnapshot: () => snap,
    getLang: () => lang,
    getSelectedNodeIds: () => selectedNodeIds,
    getHoveredNodeId: () => null,
    getViewportState: () => ({
      mode: "2d",
      zoom: 1.0,
      panX: 0,
      panY: 0,
      layoutAlgo: "dag_layered",
      themeId: "maquette",
    }),
    focusNode: () => {},
    focusTerritory: () => {},
    selectNodes: () => {},
    pulseNodes: () => {},
    setSpotlight: (ids) => {
      spotlight = ids ? new Set(ids) : null;
    },
    getSpotlight: () => spotlight,
    setViewportDimension: () => {},
    setLayoutAlgorithm: () => {},
    openFile: async () => {},
    scrollToNode: () => {},
    openCopilotWithPrompt: () => {},
    showToast: () => {},
    activateSidebarTab: () => {},
    activateBottomDockTab: () => {},
    activateRightDrawerTab: () => {},
  };
}

test("KeystavePluginHost registers core and official plugins with slot mapping", async () => {
  const snap = createMockSnapshot();
  const env = createMockEnvironment(snap);
  const host = new KeystavePluginHost(env);

  for (const p of createBuiltinCorePlugins()) {
    await host.registerPlugin(p, { forceEnable: true, trustTier: "builtin" });
  }
  await host.registerPlugin(createRiskRadarExtensionPlugin(), { forceEnable: true, trustTier: "official" });

  const installed = host.getInstalledPlugins();
  assert.ok(installed.length >= 4, "Should have registered at least 4 builtin plugins");

  const riskRadar = host.getPlugin("ext.risk-radar");
  assert.ok(riskRadar, "Risk Radar extension must be present");
  assert.strictEqual(riskRadar?.enabled, true, "Risk Radar should be enabled by default");

  // Check slot registrations
  assert.ok(host.sidebarTabs.has("docs"), "Built-in docs sidebar tab registered");
  assert.ok(host.sidebarTabs.has("risk-radar"), "Risk Radar sidebar tab registered");
  assert.ok(host.rightDrawerTabs.has("risk-radar"), "Risk Radar right drawer tab registered");
  assert.ok(host.bottomDockTabs.has("timeline"), "Timeline bottom dock tab registered");
  assert.ok(host.slashCommands.has("/risk"), "Risk slash command registered");

  // Check card action chips evaluation
  const nodeB = snap.scene!.nodes[1];
  const chips = host.evaluateCardActionChips(nodeB);
  assert.ok(chips.length > 0, "Card action chips should evaluate on falsified node");
  assert.ok(chips[0].key.startsWith("risk-chip::"), "Action chip key starts with risk-chip::");

  // Check node decorators evaluation
  const decs = host.evaluateNodeDecorators(nodeB);
  assert.ok(decs.length > 0, "Decorators should evaluate on falsified node");
  assert.ok(Boolean(decs[0].badgeText), "Decorator should include badgeText for 2D/3D canvas rendering");
  assert.strictEqual(decs[0].colorHex, "#F43F5E", "Falsified risk decorator should use crimson #F43F5E");

  // Check dynamic editor token rules
  const rules = host.getDynamicEditorTokenRules();
  assert.ok(rules.some((r) => r.id === "ext.risk-radar.token"), "Risk radar token rule registered");

  // Check disabling plugin
  await host.setPluginEnabled("ext.risk-radar", false);
  assert.strictEqual(host.getPlugin("ext.risk-radar")?.enabled, false);
  const disabledRules = host.getDynamicEditorTokenRules();
  assert.ok(!disabledRules.some((r) => r.id === "ext.risk-radar.token"), "Disabled plugin rules must be unmounted");

  // Re-enable
  await host.setPluginEnabled("ext.risk-radar", true);
  assert.strictEqual(host.getPlugin("ext.risk-radar")?.enabled, true);
});

test("KeystavePluginHost enforces security gating on third-party URL plugins", async () => {
  const snap = createMockSnapshot();
  const env = createMockEnvironment(snap);
  const host = new KeystavePluginHost(env);

  assert.strictEqual(host.isThirdPartyEnabled(), false, "Third-party plugins must be disabled by default");

  // Loading without toggle should throw security error
  await assert.rejects(
    async () => {
      await host.loadPluginFromUrl("https://example.com/test-plugin.js");
    },
    /允许加载第三方插件|Third-party plugins allowed/,
    "Must reject loading remote script when security gate is off",
  );

  // Enable third-party plugins
  await host.setThirdPartyEnabled(true);
  assert.strictEqual(host.isThirdPartyEnabled(), true);

  // Built-in core plugin uninstall must return false
  for (const p of createBuiltinCorePlugins()) {
    await host.registerPlugin(p, { forceEnable: true, trustTier: "builtin" });
  }
  const uninstalled = await host.uninstallPlugin("builtin.docs");
  assert.strictEqual(uninstalled, false, "Built-in plugins cannot be uninstalled");
});

test("Preset URL routing distinguishes evidence-matrix vs causal-heatmap and supports ESM/CJS cachedSource", async () => {
  const snap = createMockSnapshot();
  const env = createMockEnvironment(snap);
  const host = new KeystavePluginHost(env);
  await host.setThirdPartyEnabled(true);

  const evidenceRec = await host.loadPluginFromUrl("keystave://plugins/evidence-matrix.js");
  assert.strictEqual(
    evidenceRec.definition.manifest.id,
    "thirdparty.evidence-matrix",
    "keystave://plugins/evidence-matrix.js must load thirdparty.evidence-matrix, not causal-heatmap",
  );
  assert.ok(
    host.sidebarTabs.has("evidence-matrix"),
    "Evidence Matrix sidebar tab must be registered",
  );

  const heatmapRec = await host.loadPluginFromUrl("keystave://plugins/causal-heatmap.js");
  assert.strictEqual(
    heatmapRec.definition.manifest.id,
    "thirdparty.causal-heatmap",
    "keystave://plugins/causal-heatmap.js must load thirdparty.causal-heatmap",
  );
  assert.ok(
    host.rightDrawerTabs.has("causal-heatmap"),
    "Causal Heatmap right drawer tab must be registered",
  );

  // Test CommonJS (`module.exports = ...`) third-party source evaluation & cachedSource preservation
  const cjsSource = `
    const helperTag = "CJS_OK";
    module.exports = {
      manifest: {
        id: "thirdparty.custom-cjs",
        name: "Custom CJS Plugin",
        version: "1.0.0",
        description: "Test CJS plugin",
        author: "QA",
        slots: ["agent.tool"]
      },
      activate(ctx) {
        ctx.registerAgentTool({
          name: "cjs_echo",
          description: "Echoes helper tag",
          execute: (params) => helperTag + ":" + String(params.msg ?? "")
        });
      }
    };
  `;
  const cjsRec = await host.loadPluginFromUrl("https://example.com/custom-cjs.js", {
    cachedSource: cjsSource,
  });
  assert.strictEqual(cjsRec.definition.manifest.id, "thirdparty.custom-cjs");
  assert.strictEqual(cjsRec.cachedSource, cjsSource, "cachedSource must be preserved on record");
  const echoOut = await host.executeAgentTool("cjs_echo", { msg: "hello" });
  assert.strictEqual(echoOut.executed, true);
  assert.strictEqual(echoOut.output, "CJS_OK:hello");
});

test("Snapshot-level memoization caches risk assessments, node degrees, decorators, and card chips", async () => {
  const snap = createMockSnapshot();
  const env = createMockEnvironment(snap);
  const host = new KeystavePluginHost(env);
  await host.registerPlugin(createRiskRadarExtensionPlugin(), {
    forceEnable: true,
    trustTier: "official",
  });

  // 1. evaluateSceneRiskAssessments & evaluateSceneNodeDegrees return identical Map references on unchanged snapshot
  const riskMap1 = evaluateSceneRiskAssessments(snap, "zh");
  const riskMap2 = evaluateSceneRiskAssessments(snap, "zh");
  assert.strictEqual(riskMap1, riskMap2, "Risk assessment map should be memoized for identical snapshot");

  const degMap1 = evaluateSceneNodeDegrees(snap);
  const degMap2 = evaluateSceneNodeDegrees(snap);
  assert.strictEqual(degMap1, degMap2, "Node degree map should be memoized for identical snapshot");

  // 2. evaluateNodeDecorators & evaluateCardActionChips return cached arrays per node
  const nodeB = snap.scene!.nodes[1];
  const dec1 = host.evaluateNodeDecorators(nodeB);
  const dec2 = host.evaluateNodeDecorators(nodeB);
  assert.strictEqual(dec1, dec2, "Decorator evaluation should hit per-snapshot cache");

  const chips1 = host.evaluateCardActionChips(nodeB);
  const chips2 = host.evaluateCardActionChips(nodeB);
  assert.strictEqual(chips1, chips2, "Card chip evaluation should hit per-snapshot cache");

  // 3. Mutating snapshot status invalidates memoized caches
  nodeB.status = "active";
  const riskMap3 = evaluateSceneRiskAssessments(snap, "zh");
  assert.notStrictEqual(riskMap3, riskMap1, "Risk assessment map must recompute when node status changes");
  const dec3 = host.evaluateNodeDecorators(nodeB);
  assert.notStrictEqual(dec3, dec1, "Decorator cache must invalidate when snapshot signature changes");
});

test("All 5 newly wired extension slots (overview.kpi, doc.headerAction, sidebar.headerAction, agent.tool, canvas.layout) evaluate end-to-end", async () => {
  const snap = createMockSnapshot();
  const env = createMockEnvironment(snap);
  const host = new KeystavePluginHost(env);
  await host.registerPlugin(createRiskRadarExtensionPlugin(), {
    forceEnable: true,
    trustTier: "official",
  });

  // 1. overview.kpi
  const kpis = host.evaluateOverviewKpis();
  assert.strictEqual(kpis.length, 1);
  assert.strictEqual(kpis[0].id, "ext.risk-radar.kpi");
  assert.strictEqual(kpis[0].value, "50%");

  // 2. doc.headerAction & sidebar.headerAction
  assert.ok(
    host.docHeaderActions.has("ext.risk-radar.doc-action"),
    "Risk Radar must register doc.headerAction",
  );
  assert.ok(
    host.sidebarHeaderActions.has("ext.risk-radar.sidebar-action"),
    "Risk Radar must register sidebar.headerAction",
  );

  // 3. agent.tool
  assert.ok(host.agentTools.has("audit_causal_risk"), "Risk Radar must register audit_causal_risk agent tool");
  const toolReport = await host.executeAgentTool("audit_causal_risk", { node_id: "node-beta" });
  assert.ok(
    toolReport.executed && String(toolReport.output).includes("node-beta"),
    "Agent tool must return node risk report",
  );

  // 4. canvas.layout
  await host.registerPlugin(
    defineKeystavePlugin({
      manifest: {
        id: "ext.custom-spiral-layout",
        name: "Spiral Layout",
        version: "1.0.0",
        description: "Test custom layout slot",
        author: "Keystave",
        slots: ["canvas.layout"],
      },
      activate(ctx) {
        ctx.registerLayoutAlgorithm({
          id: "spiral_test",
          label: "Spiral",
          computeNodeOffsets: ({ nodes }) => {
            const m = new Map<string, { dx: number; dy: number }>();
            nodes.forEach((n, idx) => {
              m.set(n.node_id.replace(/^#/, ""), { dx: idx * 150 + 40, dy: idx * 90 + 60 });
            });
            return m;
          },
        });
      },
    }),
  );

  const offsets = host.evaluateLayoutOffsets("spiral_test", {
    nodes: snap.scene!.nodes,
    edges: snap.scene!.edges,
    mode: "2d",
  });
  assert.ok(offsets, "Custom canvas.layout algorithm must evaluate offsets");
  assert.deepStrictEqual(offsets?.get("node-alpha"), { dx: 40, dy: 60 });
  assert.deepStrictEqual(offsets?.get("node-beta"), { dx: 190, dy: 150 });
});

test("Multi-plugin spotlight ownership isolation and panel teardown lifecycle", async () => {
  const snap = createMockSnapshot();
  const env = createMockEnvironment(snap);
  const host = new KeystavePluginHost(env);

  let pluginATeardownCalls = 0;

  await host.registerPlugin(
    defineKeystavePlugin({
      manifest: {
        id: "ext.plugin-a",
        name: "Plugin A",
        version: "1.0.0",
        description: "Spotlight owner A",
        author: "QA",
        slots: ["rightDrawer.tab"],
      },
      activate(ctx) {
        ctx.canvas.setSpotlight(["node-alpha"]);
        ctx.registerRightDrawerTab({
          id: "tab-a",
          title: "Tab A",
          icon: "alertTriangle",
          renderView: () => {
            return () => {
              pluginATeardownCalls++;
            };
          },
        });
      },
    }),
  );

  await host.registerPlugin(
    defineKeystavePlugin({
      manifest: {
        id: "ext.plugin-b",
        name: "Plugin B",
        version: "1.0.0",
        description: "Non-owner B",
        author: "QA",
        slots: [],
      },
      activate(ctx) {
        // Plugin B tries to clear spotlight without owning it
        ctx.canvas.setSpotlight(null);
      },
    }),
  );

  // Plugin A's spotlight must remain intact even after Plugin B calls setSpotlight(null) or deactivates
  assert.deepStrictEqual(
    Array.from(env.getSpotlight() ?? []),
    ["node-alpha"],
    "Plugin B must not overwrite or clear Plugin A's active spotlight",
  );
  await host.setPluginEnabled("ext.plugin-b", false);
  assert.deepStrictEqual(
    Array.from(env.getSpotlight() ?? []),
    ["node-alpha"],
    "Deactivating Plugin B must not clear Plugin A's spotlight",
  );

  // Deactivating Plugin A (the owner) must clear its spotlight
  await host.setPluginEnabled("ext.plugin-a", false);
  assert.strictEqual(
    env.getSpotlight(),
    null,
    "Deactivating the spotlight owner plugin must clear the spotlight",
  );
  assert.strictEqual(pluginATeardownCalls, 0);
});

test("escapePluginHtml sanitizes script tags and attribute quotes", () => {
  const malicious = `<img src=x onerror="alert('xss')"> & <script>evil()</script>`;
  const escaped = escapePluginHtml(malicious);
  assert.ok(!escaped.includes("<script>"), "Must escape <script> tag");
  assert.ok(!escaped.includes("<img"), "Must escape <img tag");
  assert.strictEqual(
    escaped,
    "&lt;img src=x onerror=&quot;alert(&#39;xss&#39;)&quot;&gt; &amp; &lt;script&gt;evil()&lt;/script&gt;",
  );
});

test("15th extension slot (command) executes by ID and keyboard shortcut, and Risk Radar registers toggle-spotlight command", async () => {
  const snap = createMockSnapshot();
  const env = createMockEnvironment(snap);
  const host = new KeystavePluginHost(env);

  await host.registerPlugin(createRiskRadarExtensionPlugin(), {
    forceEnable: true,
    trustTier: "official",
  });

  assert.ok(
    host.commands.has("ext.risk-radar.toggle-spotlight"),
    "Risk Radar must register ext.risk-radar.toggle-spotlight command",
  );
  assert.strictEqual(env.getSpotlight(), null);

  // Execute via executeCommand
  const executed = await host.executeCommand("ext.risk-radar.toggle-spotlight");
  assert.strictEqual(executed, true);
  assert.deepStrictEqual(
    Array.from(env.getSpotlight() ?? []),
    ["node-beta"],
    "Executing toggle-spotlight must spotlight high-risk node-beta",
  );

  // Execute via keyboard shortcut Alt+Shift+R
  const shortcutMatched = host.matchAndExecuteShortcut({
    key: "r",
    metaKey: false,
    ctrlKey: false,
    shiftKey: true,
    altKey: true,
  });
  assert.strictEqual(shortcutMatched, true);
  assert.strictEqual(
    env.getSpotlight(),
    null,
    "Second invocation via Alt+Shift+R must clear Risk Radar spotlight",
  );
});

test("canvas.overlay under-nodes renders causal heatmap auras in 2D and 3D using unified projectPoint", async () => {
  const snap = createMockSnapshot();
  // Ensure node-alpha has degree >= 2 for causal heatmap threshold
  snap.scene!.edges.push({
    branch_id: "main",
    source_id: "#node-beta",
    target_id: "#node-alpha",
    relation: "supports",
    polarity: "positive",
  });
  const env = createMockEnvironment(snap);
  const host = new KeystavePluginHost(env);
  await host.setThirdPartyEnabled(true);

  await host.registerPlugin(createDemoUrlCausalHeatmapPlugin("keystave://plugins/causal-heatmap.js"), {
    forceEnable: true,
    trustTier: "third-party",
  });

  const drawnArcs: Array<{ x: number; y: number; r: number }> = [];
  const mockCtx = {
    save() {},
    restore() {},
    beginPath() {},
    arc(x: number, y: number, r: number) {
      drawnArcs.push({ x, y, r });
    },
    fill() {},
    stroke() {},
    setLineDash() {},
    createRadialGradient() {
      return { addColorStop() {} };
    },
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
  } as unknown as CanvasRenderingContext2D;

  const nodePositions = new Map<string, { wx: number; wy: number; wz: number }>([
    ["node-alpha", { wx: 100, wy: 200, wz: 0 }],
    ["node-beta", { wx: 300, wy: 200, wz: 0 }],
  ]);

  // 2D mode: projectPoint returns world coordinates (wx, wy) directly
  host.drawCanvasOverlays("under-nodes", {
    ctx: mockCtx,
    mode: "2d",
    zoom: 1,
    panX: 0,
    panY: 0,
    animTick: 0,
    snapshot: snap,
    nodePositions,
    projectPoint: (wx, wy) => ({ x: wx, y: wy }),
  });

  assert.ok(drawnArcs.length >= 1, "under-nodes overlay must draw heatmap aura ring arcs in 2D");
  assert.strictEqual(drawnArcs[0].x, 100 + 114, "2D center X must be wx + 114 via projectPoint");
  assert.strictEqual(drawnArcs[0].y, 200 + 41, "2D center Y must be wy + 41 via projectPoint");
});

test("EditorTokenRuleExtension colorHex propagates into scanKeystaveLineTokens and Risk Radar @risk(...) token", async () => {
  const snap = createMockSnapshot();
  const env = createMockEnvironment(snap);
  const host = new KeystavePluginHost(env);

  await host.registerPlugin(createRiskRadarExtensionPlugin(), {
    forceEnable: true,
    trustTier: "official",
  });

  const rules = Array.from(host.editorTokenRules.values());
  assert.strictEqual(rules.length, 1);
  assert.strictEqual(rules[0].ext.colorHex, "#F59E0B");

  setDynamicEditorTokenRules(
    rules.map((r) => ({
      id: r.ext.id,
      regex: r.ext.regex,
      kind: r.ext.kind,
      formatLabel: r.ext.formatLabel,
      colorHex: r.ext.colorHex,
    })),
  );

  const tokens = scanKeystaveLineTokens("- [decision] #node-beta @risk(critical) Revert pricing", 0);
  const customTok = tokens.find((t) => t.label === "RISK · CRITICAL");
  assert.ok(customTok, "Must match @risk(critical) custom plugin token");
  assert.strictEqual(customTok?.colorHex, "#F59E0B", "Custom token must carry colorHex from plugin rule");

  setDynamicEditorTokenRules([]);
});

test("Bridge events (onNodeHover, onTerritoryClick, onCameraDimensionChange, onTemporalChange) and reloadPlugin error capture", async () => {
  const snap = createMockSnapshot();
  const env = createMockEnvironment(snap);
  const host = new KeystavePluginHost(env);

  const receivedEvents: string[] = [];
  let shouldThrowOnReload = false;

  await host.registerPlugin(
    defineKeystavePlugin({
      manifest: {
        id: "ext.event-listener-test",
        name: "Event Listener Test",
        version: "1.0.0",
        description: "Verifies bridge event emitters and reload error capture",
        author: "QA",
        slots: [],
      },
      activate(ctx) {
        if (shouldThrowOnReload) {
          throw new Error("Simulated reload failure");
        }
        ctx.canvas.onNodeHover((node) => receivedEvents.push(`hover:${node?.node_id ?? "null"}`));
        ctx.canvas.onTerritoryClick((t) => receivedEvents.push(`territory:${t.caseId}`));
        ctx.canvas.onCameraDimensionChange((dim) => receivedEvents.push(`dim:${dim}`));
        ctx.canvas.onTemporalChange((ts) => receivedEvents.push(`temporal:${ts}`));
      },
    }),
  );

  host.emitNodeHover(snap.scene!.nodes[0]);
  host.emitTerritoryClick({ caseId: "case-alpha", relPath: "cases/case-alpha.md" });
  host.emitCameraDimensionChange("3d");
  host.emitTemporalChange("2026-03-05");

  assert.deepStrictEqual(receivedEvents, [
    "hover:#node-alpha",
    "territory:case-alpha",
    "dim:3d",
    "temporal:2026-03-05",
  ]);

  // Simulate an error during reloadPlugin and verify record.error is captured cleanly without crashing
  shouldThrowOnReload = true;
  await host.reloadPlugin("ext.event-listener-test");
  const rec = host.getPlugin("ext.event-listener-test");
  assert.ok(rec?.error?.includes("Simulated reload failure"), "reloadPlugin must capture activation error on record");
});

test("Round 3.1 & 3.2: CanvasBridge.pulseNodes composite key resolution and custom canvas.layout label/cycle/fallback", async () => {
  const host = initKeystavePluginSystem();

  // Register a custom plugin that pulses a node and registers a custom layout algorithm
  await host.registerPlugin(
    defineKeystavePlugin({
      manifest: {
        id: "ext.round3-canvas-test",
        name: "Round 3 Canvas Test",
        version: "1.0.0",
        description: "Tests pulseNodes composite keys and custom layout lifecycle",
        author: "QA",
        slots: ["canvas.layout", "command"],
      },
      activate(ctx) {
        ctx.registerLayoutAlgorithm({
          id: "custom_spiral_ring",
          label: { zh: "螺旋环布局", en: "Spiral Ring" },
          computeNodeOffsets: ({ nodes }) => {
            const m = new Map<string, { dx: number; dy: number }>();
            nodes.forEach((n, idx) => {
              m.set(n.node_id.replace(/^#/, ""), { dx: idx * 120, dy: idx * 80 });
            });
            return m;
          },
        });
        ctx.registerCommand({
          id: "ext.round3.pulse",
          title: "Pulse Node Alpha",
          run: () => {
            ctx.canvas.pulseNodes(["#node-alpha"], "#38BDF8");
          },
        });
      },
    }),
  );

  // 1. Verify pulseNodes populates nodeTemporalStateMap with composite branch key
  host.executeCommand("ext.round3.pulse");
  const pulseState = getNodeTemporalPulseState("#node-alpha");
  assert.ok(pulseState, "pulseNodes must populate or update composite key in nodeTemporalStateMap");
  assert.strictEqual(pulseState?.pulse, 1.0);
  assert.strictEqual(pulseState?.accentHex, "#38BDF8");

  // 2. Verify custom layout display label & cycling
  setSpatialLayoutAlgorithm("custom_spiral_ring", false);
  const label = getLayoutDisplayLabel("custom_spiral_ring");
  assert.ok(
    label === "螺旋环布局" || label === "Spiral Ring",
    `Expected localized plugin layout label, got: ${label}`,
  );

  setSpatialLayoutAlgorithm("compact_matrix", false);
  const cycled = cycleSpatialLayoutAlgorithm();
  assert.strictEqual(
    cycled,
    "custom_spiral_ring",
    "cycleSpatialLayoutAlgorithm must include registered plugin layout algorithms after compact_matrix",
  );

  // 3. Disabling/uninstalling the plugin while its layout is active must fall back to 'dag_layered'
  await host.uninstallPlugin("ext.round3-canvas-test");
  const nextAfterFallback = cycleSpatialLayoutAlgorithm();
  assert.strictEqual(
    nextAfterFallback,
    "chronological",
    "After uninstalling active custom layout plugin, layout must fall back to dag_layered (so cycling next yields chronological)",
  );
  setSpatialLayoutAlgorithm("dag_layered", false);
});

test("Round 3.3: EditorBridge.getActiveFile reads live unsaved content via getLiveActiveFileContent", async () => {
  const snap = createMockSnapshot();
  snap.active_file_content = "# Stale Snapshot Content\n";
  let liveBufferContent = "---\ncase_id: case-alpha\n---\n# Live Unsaved Buffer Content\n";
  const env = createMockEnvironment(snap);
  env.getLiveActiveFileContent = () => liveBufferContent;

  const host = new KeystavePluginHost(env);
  let capturedFromBridge = "";

  await host.registerPlugin(
    defineKeystavePlugin({
      manifest: {
        id: "ext.live-editor-test",
        name: "Live Editor Test",
        version: "1.0.0",
        description: "Verifies live editor buffer read during debounce window",
        author: "QA",
        slots: ["command"],
      },
      activate(ctx) {
        ctx.registerCommand({
          id: "ext.live-editor.read",
          title: "Read Active File",
          run: () => {
            capturedFromBridge = ctx.editor.getActiveFile().content;
          },
        });
      },
    }),
  );

  host.executeCommand("ext.live-editor.read");
  assert.strictEqual(
    capturedFromBridge,
    liveBufferContent,
    "ctx.editor.getActiveFile() must return live unsaved buffer content instead of stale snapshot content",
  );
});

test("Round 3.4: Plugin agent.tool bridges to KeystavePiAgentRuntime and formatPluginAgentMarkdownToHtml formats #node-id & escapes XSS", async () => {
  const formatted = formatPluginAgentMarkdownToHtml(
    "### Audit <script>alert(1)</script>\n- **#node-alpha** (`RISK 82`): Stale cascade from #node-beta",
  );
  assert.ok(!formatted.includes("<script>"), "Raw HTML tags in plugin markdown must be escaped");
  assert.ok(formatted.includes("<h4>Audit &lt;script&gt;alert(1)&lt;/script&gt;</h4>"));
  assert.ok(
    formatted.includes("<code>#node-alpha</code>") && formatted.includes("<code>#node-beta</code>"),
    "Standalone #node-id tokens must be wrapped in <code>#node-id</code> for linkifyAgentRefs",
  );

  const runtime = new KeystavePiAgentRuntime({
    getVaultContext: () => ({
      project_id: "proj-mock",
      project_name: "Mock Project",
      project_mode: "general",
      active_file_path: "cases/case-alpha.md",
      active_branch_id: "main",
      scrubber_timestamp: null,
      highlighted_entity: null,
      focused_node_id: "node-alpha",
      pinned_node_ids: [],
      nodes: [],
      edges: [],
    }),
    executeUpsert: async () => ({
      node_id: "n-1",
      node_type: "note",
      file_path: "cases/case-alpha.md",
      markdown_line: "- [note] #n-1 test",
    }),
  });

  runtime.setDynamicPluginTools([
    {
      name: "audit_causal_risk",
      description: "Audits causal fragility",
      execute: async (params) =>
        formatPluginAgentMarkdownToHtml(`### Risk Report for #${params.node_id ?? "all"}`),
    },
  ]);

  assert.ok(
    runtime.getRegisteredToolNames().includes("audit_causal_risk"),
    "KeystavePiAgentRuntime must include dynamically registered plugin tools",
  );

  const turnRes = await runtime.runPrompt("Please run audit_causal_risk on #node-beta");
  assert.ok(
    turnRes.traces.some((t) => t.tool === "audit_causal_risk"),
    "Embedded Pi planner must invoke dynamic plugin tool when referenced",
  );
  assert.ok(
    turnRes.assistantMarkdown.includes("<code>#node-beta</code>"),
    "Synthesized markdown must include formatted plugin tool output",
  );
});

test("Round 3.5 & 3.6: DOM slots i18n update, deterministic tab order sorting, and openPluginCustomModal security & Esc dismissal", async () => {
  const prevDoc = (globalThis as Record<string, unknown>).document;

  class MockElement {
    tagName: string;
    id = "";
    className = "";
    title = "";
    type = "";
    hidden = false;
    placeholder = "";
    textContent = "";
    private _innerHTML = "";
    dataset: Record<string, string> = {};
    attributes = new Map<string, string>();
    children: MockElement[] = [];
    parentElement: MockElement | null = null;
    listeners = new Map<string, Array<(ev?: any) => void>>();
    classList = {
      classes: new Set<string>(),
      add: (...cls: string[]) => cls.forEach((c) => this.classList.classes.add(c)),
      remove: (...cls: string[]) => cls.forEach((c) => this.classList.classes.delete(c)),
      toggle: (cls: string, force?: boolean) => {
        const next = force !== undefined ? force : !this.classList.classes.has(cls);
        if (next) this.classList.classes.add(cls);
        else this.classList.classes.delete(cls);
        return next;
      },
      contains: (cls: string) => this.classList.classes.has(cls),
    };

    constructor(tagName: string) {
      this.tagName = tagName.toUpperCase();
    }

    get innerHTML(): string {
      return this._innerHTML;
    }

    set innerHTML(val: string) {
      this._innerHTML = val;
      if (val === "") {
        this.children = [];
      }
    }

    get childElementCount(): number {
      return this.children.length;
    }

    setAttribute(k: string, v: string) {
      this.attributes.set(k, v);
    }

    getAttribute(k: string): string | null {
      return this.attributes.get(k) ?? null;
    }

    appendChild(child: MockElement) {
      if (child.parentElement) {
        child.parentElement.children = child.parentElement.children.filter((c) => c !== child);
      }
      child.parentElement = this;
      this.children.push(child);
      return child;
    }

    insertBefore(child: MockElement, ref: MockElement | null) {
      if (child.parentElement) {
        child.parentElement.children = child.parentElement.children.filter((c) => c !== child);
      }
      child.parentElement = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) {
        this.children.splice(idx, 0, child);
      } else {
        this.children.push(child);
      }
      return child;
    }

    remove() {
      if (this.parentElement) {
        this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
        this.parentElement = null;
      }
    }

    addEventListener(ev: string, cb: (e?: any) => void) {
      const arr = this.listeners.get(ev) ?? [];
      arr.push(cb);
      this.listeners.set(ev, arr);
    }

    querySelector(sel: string): MockElement | null {
      return this.querySelectorAll(sel)[0] ?? null;
    }

    querySelectorAll(sel: string): MockElement[] {
      const results: MockElement[] = [];
      const visit = (el: MockElement) => {
        for (const c of el.children) {
          if (matchesSelector(c, sel)) results.push(c);
          visit(c);
        }
      };
      visit(this);
      return results;
    }
  }

  function matchesSelector(el: MockElement, sel: string): boolean {
    if (sel.includes(",")) {
      return sel.split(",").some((s) => matchesSelector(el, s.trim()));
    }
    const idMatch = sel.match(/^#([a-zA-Z0-9_-]+)$/);
    if (idMatch) return el.id === idMatch[1];
    const dataRibbon = sel.match(/\[data-ribbon-tab="([^"]+)"\]/);
    if (dataRibbon) return el.dataset.ribbonTab === dataRibbon[1];
    const dataSidebar = sel.match(/\[data-sidebar-tab="([^"]+)"\]/);
    if (dataSidebar) return el.dataset.sidebarTab === dataSidebar[1];
    const dataPanel = sel.match(/\.sidebar-tab-panel\[data-tab-panel="([^"]+)"\]/);
    if (dataPanel) return el.dataset.tabPanel === dataPanel[1];
    const dataAction = sel.match(/button\[data-plugin-action-id="([^"]+)"\]/);
    if (dataAction) return el.dataset.pluginActionId === dataAction[1];
    if (sel === "[data-plugin-modal-close]") {
      return el.dataset.pluginModalClose === "true";
    }
    return false;
  }

  const root = new MockElement("div");
  const body = new MockElement("body");
  root.appendChild(body);
  const ribbon = new MockElement("nav");
  ribbon.id = "obsidian-ribbon";
  const sidebar = new MockElement("aside");
  sidebar.id = "obsidian-sidebar";
  sidebar.setAttribute("data-sidebar-tab", "tab-order-50");
  body.appendChild(ribbon);
  body.appendChild(sidebar);

  const docListeners = new Map<string, Set<(ev?: any) => void>>();
  (globalThis as Record<string, unknown>).document = {
    body,
    createElement: (tag: string) => new MockElement(tag),
    getElementById: (id: string) => {
      const all = root.querySelectorAll(`#${id}`);
      return all[0] ?? null;
    },
    querySelector: (sel: string) => root.querySelector(sel),
    querySelectorAll: (sel: string) => root.querySelectorAll(sel),
    addEventListener: (ev: string, cb: (e?: any) => void) => {
      if (!docListeners.has(ev)) docListeners.set(ev, new Set());
      docListeners.get(ev)!.add(cb);
    },
    removeEventListener: (ev: string, cb: (e?: any) => void) => {
      docListeners.get(ev)?.delete(cb);
    },
  };

  try {
    const snap = createMockSnapshot();
    let currentLang: "zh" | "en" = "zh";
    const env = createMockEnvironment(snap);
    env.getLang = () => currentLang;
    const host = new KeystavePluginHost(env);

    // Register order=60 first, then order=25 second -> verify ribbon buttons are sorted [25, 60]
    await host.registerPlugin(
      defineKeystavePlugin({
        manifest: {
          id: "ext.order-60",
          name: "Order 60",
          version: "1.0.0",
          description: "Order 60",
          author: "QA",
          slots: ["sidebar.tab", "command"],
        },
        activate(ctx) {
          ctx.registerSidebarTab({
            id: "tab-order-60",
            title: { zh: "面板六十", en: "Panel 60" },
            icon: "layers",
            order: 60,
            headerActions: [
              {
                id: "act-1",
                label: { zh: "刷新动作", en: "Refresh Action" },
                onClick: () => {},
              },
            ],
            render: () => {},
          });
          ctx.registerCommand({
            id: "ext.open-modal-xss",
            title: "Open Modal",
            run: () => {
              ctx.ui.openModal({
                id: "test-plugin-modal",
                title: 'Modal <img src=x onerror=alert(1)>',
                subtitle: "Sub <script>evil()</script>",
                bodyHtml: '<p onclick="evil()">Body</p><script>evil()</script>',
                confirmText: "OK <b>1</b>",
                cancelText: "No <i>2</i>",
                onConfirm: () => true,
              });
            },
          });
        },
      }),
    );

    await host.registerPlugin(
      defineKeystavePlugin({
        manifest: {
          id: "ext.order-25",
          name: "Order 25",
          version: "1.0.0",
          description: "Order 25",
          author: "QA",
          slots: ["sidebar.tab"],
        },
        activate(ctx) {
          ctx.registerSidebarTab({
            id: "tab-order-25",
            title: { zh: "面板二五", en: "Panel 25" },
            icon: "sparkles",
            order: 25,
            render: () => {},
          });
        },
      }),
    );

    const ribbonTabIds = ribbon.children.map((c) => c.dataset.ribbonTab);
    assert.deepStrictEqual(
      ribbonTabIds,
      ["tab-order-25", "tab-order-60"],
      "Ribbon buttons must be sorted by `order` even when lower-order plugin is registered later",
    );

    // Verify header action label updates when switching language zh -> en
    const panel60 = sidebar.querySelector('.sidebar-tab-panel[data-tab-panel="tab-order-60"]')!;
    const actionsWrap = new MockElement("div");
    actionsWrap.id = "sidebar-plugin-actions-tab-order-60";
    panel60.appendChild(actionsWrap);
    host.syncDynamicDomSlots();
    assert.ok(actionsWrap.children[0].innerHTML.includes("刷新动作"));

    currentLang = "en";
    host.syncDynamicDomSlots();
    assert.ok(
      actionsWrap.children[0].innerHTML.includes("Refresh Action"),
      "Existing sidebar headerAction button label must update on language switch to English",
    );

    // Verify openModal XSS escaping, .open class, and Escape key dismissal
    host.executeCommand("ext.open-modal-xss");
    const modalEl = body.children.find((c) => c.id === "test-plugin-modal");
    assert.ok(modalEl, "Plugin modal must be appended to document.body");
    assert.ok(modalEl!.classList.contains("open"), "Plugin modal backdrop must have .open class");
    assert.ok(
      !modalEl!.innerHTML.includes("<script>") &&
        !modalEl!.innerHTML.includes("<img") &&
        !modalEl!.innerHTML.includes("onclick="),
      "Plugin modal title, subtitle, and bodyHtml must strip/escape XSS payloads",
    );
    assert.ok(
      modalEl!.innerHTML.includes("&lt;img src=x onerror=alert(1)&gt;"),
      "Modal title HTML must be escaped",
    );

    // Dispatch Escape keydown on document -> modal must be removed and listener cleaned up
    for (const listener of docListeners.get("keydown") ?? []) {
      listener({ key: "Escape", stopPropagation() {} });
    }
    assert.strictEqual(
      body.children.find((c) => c.id === "test-plugin-modal"),
      undefined,
      "Pressing Escape must close and remove the plugin modal from DOM",
    );
  } finally {
    (globalThis as Record<string, unknown>).document = prevDoc;
  }
});

test("Round 3.7: Risk Radar plugin resets closure state on deactivate and resyncs spotlight ownership", async () => {
  const snap = createMockSnapshot();
  const env = createMockEnvironment(snap);
  const host = new KeystavePluginHost(env);

  await host.registerPlugin(createRiskRadarExtensionPlugin(), {
    forceEnable: true,
    trustTier: "official",
  });

  const toolbarExt = host.canvasToolbarItems.get("ext.risk-radar.toolbar")?.ext;
  assert.ok(toolbarExt, "Risk Radar toolbar item must be registered");
  assert.strictEqual(toolbarExt?.active?.(), false);

  // Click toolbar button to activate Risk Radar spotlight
  toolbarExt!.onClick();
  assert.strictEqual(toolbarExt?.active?.(), true);
  assert.strictEqual(host.getSpotlightOwnerPluginId(), "ext.risk-radar");

  // Another plugin steals the spotlight
  await host.registerPlugin(
    defineKeystavePlugin({
      manifest: {
        id: "ext.spotlight-stealer",
        name: "Spotlight Stealer",
        version: "1.0.0",
        description: "Steals spotlight",
        author: "QA",
        slots: ["command"],
      },
      activate(ctx) {
        ctx.registerCommand({
          id: "ext.steal-spot",
          title: "Steal",
          run: () => ctx.canvas.setSpotlight(["node-alpha"]),
        });
      },
    }),
  );
  host.executeCommand("ext.steal-spot");
  assert.strictEqual(host.getSpotlightOwnerPluginId(), "ext.spotlight-stealer");

  // Risk Radar's active() check must immediately recognize it no longer owns the spotlight
  assert.strictEqual(
    toolbarExt?.active?.(),
    false,
    "Risk Radar toolbar active() must return false when another plugin steals spotlight ownership",
  );
});

test("Round 4.1 & 4.4: EditorBridge controlled write methods (replaceActiveFileBody & insertTextAtCursor) and synchronous registerBuiltinPlugins batching", async () => {
  const snap = createMockSnapshot();
  snap.active_file_path = "cases/case-alpha.md";
  snap.active_file_content = "---\ntitle: Alpha Case\n---\n- [event] #node-alpha Initial event\n";

  let liveBuffer = snap.active_file_content;
  const env = createMockEnvironment(snap);
  env.getLiveActiveFileContent = () => liveBuffer;
  env.replaceActiveFileBody = (newBody) => {
    liveBuffer = `---\ntitle: Alpha Case\n---\n${newBody}`;
    snap.active_file_content = liveBuffer;
    return true;
  };
  env.insertTextAtCursor = (text) => {
    liveBuffer = `${liveBuffer}${liveBuffer.endsWith("\n") ? "" : "\n"}${text}`;
    snap.active_file_content = liveBuffer;
    return true;
  };

  let slotChangeCalls = 0;
  env.onSlotsChanged = () => {
    slotChangeCalls++;
  };

  const host = new KeystavePluginHost(env);

  // Batch-register all builtin + official plugins synchronously
  host.registerBuiltinPlugins([...createBuiltinCorePlugins(), createRiskRadarExtensionPlugin()]);

  // 1. All 8 plugins must be active IMMEDIATELY and synchronously (without awaiting microtasks)
  for (const rec of host.getInstalledPlugins()) {
    assert.strictEqual(
      rec.active,
      true,
      `Plugin '${rec.definition.manifest.id}' must be synchronously active immediately after registerBuiltinPlugins`,
    );
  }
  assert.strictEqual(
    slotChangeCalls,
    1,
    "registerBuiltinPlugins must batch notifications into a single onSlotsChanged call on startup",
  );

  // 2. Register an editor plugin that uses ctx.editor.replaceActiveFileBody & ctx.editor.insertTextAtCursor
  let observedFileBefore = "";
  let observedFileAfter = "";
  host.registerBuiltinPlugin(
    defineKeystavePlugin({
      manifest: {
        id: "ext.editor-writer",
        name: "Editor Writer",
        version: "1.0.0",
        description: "Tests EditorBridge write APIs",
        author: "QA",
        slots: ["command"],
      },
      activate(ctx) {
        ctx.registerCommand({
          id: "ext.editor-writer.mutate",
          title: "Mutate Active Doc",
          run: () => {
            observedFileBefore = ctx.editor.getActiveFile().content;
            ctx.editor.replaceActiveFileBody("- [event] #node-alpha Rewritten event\n");
            ctx.editor.insertTextAtCursor("- [decision] #node-beta Inserted via EditorBridge\n");
            observedFileAfter = ctx.editor.getActiveFile().content;
          },
        });
      },
    }),
  );

  const executed = host.executeCommand("ext.editor-writer.mutate");
  assert.strictEqual(executed, true);
  assert.ok(observedFileBefore.includes("Initial event"));
  assert.ok(
    observedFileAfter.includes("title: Alpha Case") &&
      observedFileAfter.includes("Rewritten event") &&
      observedFileAfter.includes("#node-beta Inserted via EditorBridge"),
    "ctx.editor.replaceActiveFileBody and insertTextAtCursor must preserve frontmatter and mutate live content",
  );
});

test("Round 4.2: matchAndExecuteShortcut supports macOS Option/Alt key `ev.code` normalization and isolates throwing commands", () => {
  const snap = createMockSnapshot();
  const env = createMockEnvironment(snap);
  let activatedRightTab = "";
  env.activateRightDrawerTab = (tabId) => {
    activatedRightTab = tabId;
  };
  const host = new KeystavePluginHost(env);

  let ranMacAltCmd = false;
  host.registerBuiltinPlugins([
    createRiskRadarExtensionPlugin(),
    defineKeystavePlugin({
      manifest: {
        id: "ext.shortcut-guard",
        name: "Shortcut Guard",
        version: "1.0.0",
        description: "Tests macOS Option key code fallback and error isolation",
        author: "QA",
        slots: ["command"],
      },
      activate(ctx) {
        ctx.registerCommand({
          id: "ext.shortcut-guard.mac-opt",
          title: "Mac Option Test",
          shortcut: "Alt+Shift+M",
          run: () => {
            ranMacAltCmd = true;
          },
        });
        ctx.registerCommand({
          id: "ext.shortcut-guard.thrower",
          title: "Throwing Shortcut",
          shortcut: "Mod+Shift+9",
          run: () => {
            throw new Error("Simulated shortcut failure");
          },
        });
      },
    }),
  ]);

  // On macOS, pressing Option+Shift+M produces ev.key = "Â" (or "˜") and ev.code = "KeyM"
  const matchedMacOpt = host.matchAndExecuteShortcut({
    key: "Â",
    code: "KeyM",
    altKey: true,
    shiftKey: true,
  });
  assert.strictEqual(
    matchedMacOpt,
    true,
    "matchAndExecuteShortcut must match Alt+Shift+M on macOS via ev.code='KeyM' even when ev.key is a special character",
  );
  assert.strictEqual(ranMacAltCmd, true);

  // On macOS, pressing Option+Shift+R for Risk Radar produces ev.key = "‰" and ev.code = "KeyR"
  const matchedRiskRadar = host.matchAndExecuteShortcut({
    key: "‰",
    code: "KeyR",
    altKey: true,
    shiftKey: true,
  });
  assert.strictEqual(
    matchedRiskRadar,
    true,
    "Risk Radar's Alt+Shift+R shortcut must match on macOS via ev.code='KeyR'",
  );
  assert.strictEqual(host.getSpotlightOwnerPluginId(), "ext.risk-radar");

  // Throwing command shortcut must be caught and return false without crashing caller
  assert.doesNotThrow(() => {
    const res = host.matchAndExecuteShortcut({
      key: "(",
      code: "Digit9",
      metaKey: true,
      shiftKey: true,
    });
    assert.strictEqual(res, false);
  });
});

test("Round 4.3, 4.5 & 4.6: #settings-layout-select DOM sync, buildSlashPopoverItems agent.tool discovery, and applyLanguage tool description sync", async () => {
  const prevDoc = (globalThis as Record<string, unknown>).document;

  class SimpleOption {
    tagName = "OPTION";
    value = "";
    textContent = "";
    dataset: Record<string, string> = {};
    parentElement: SimpleSelect | null = null;
    remove() {
      if (this.parentElement) {
        this.parentElement.options = this.parentElement.options.filter((o) => o !== this);
        this.parentElement = null;
      }
    }
  }

  class SimpleSelect {
    id = "settings-layout-select";
    value = "dag_layered";
    options: SimpleOption[] = [];
    appendChild(opt: SimpleOption) {
      opt.parentElement = this;
      this.options.push(opt);
      return opt;
    }
    querySelectorAll(sel: string): SimpleOption[] {
      if (sel === 'option[data-plugin-slot="true"]') {
        return this.options.filter((o) => o.dataset.pluginSlot === "true");
      }
      const valMatch = sel.match(/option\[data-plugin-slot="true"\]\[value="([^"]+)"\]/);
      if (valMatch) {
        return this.options.filter(
          (o) => o.dataset.pluginSlot === "true" && o.value === valMatch[1],
        );
      }
      return [];
    }
    querySelector(sel: string): SimpleOption | null {
      return this.querySelectorAll(sel)[0] ?? null;
    }
  }

  const settingsLayoutSelect = new SimpleSelect();
  const pillEl = { id: "sidebar-settings-summary-pill", textContent: "" };

  (globalThis as Record<string, unknown>).document = {
    documentElement: { lang: "zh-CN" },
    createElement: (tag: string) => {
      if (tag.toLowerCase() === "option") return new SimpleOption();
      return {
        tagName: tag.toUpperCase(),
        dataset: {},
        style: { removeProperty() {}, setProperty() {} },
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        setAttribute() {},
        getAttribute: () => null,
        removeAttribute() {},
        addEventListener() {},
        appendChild() {},
        querySelector: () => null,
        querySelectorAll: () => [],
      };
    },
    getElementById: (id: string) => {
      if (id === "settings-layout-select") return settingsLayoutSelect;
      if (id === "sidebar-settings-summary-pill") return pillEl;
      return null;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
  };

  try {
    const host = initKeystavePluginSystem();
    const prevVersion = host.getRegistryVersion();

    await host.registerPlugin(
      defineKeystavePlugin({
        manifest: {
          id: "ext.round4-suite",
          name: "Round 4 Suite",
          version: "1.0.0",
          description: "Tests layout select, agent tool slash discovery, and i18n sync",
          author: "QA",
          slots: ["canvas.layout", "agent.tool"],
        },
        activate(ctx) {
          ctx.registerLayoutAlgorithm({
            id: "plugin.helix",
            label: { zh: "螺旋布局", en: "Helix Layout" },
            computeNodeOffsets: ({ nodes }) => {
              const m = new Map<string, { dx: number; dy: number }>();
              nodes.forEach((n, idx) => m.set(n.node_id.replace(/^#/, ""), { dx: idx * 80, dy: idx * 60 }));
              return m;
            },
          });
          ctx.registerAgentTool({
            name: "helix_Cluster_Audit",
            description: { zh: "螺旋因果簇审计工具", en: "Helix causal cluster audit tool" },
            execute: () => ({ status: "ok" }),
          });
        },
      }),
    );

    assert.ok(
      host.getRegistryVersion() > prevVersion,
      "getRegistryVersion() must increment when a plugin is registered",
    );

    // 1. Verify #settings-layout-select received the dynamic <option data-plugin-slot="true">
    const injectedOpt = settingsLayoutSelect.querySelector(
      'option[data-plugin-slot="true"][value="plugin.helix"]',
    );
    assert.ok(
      injectedOpt,
      "#settings-layout-select must receive dynamic <option> for plugin layout algorithm",
    );

    // 2. Switch to plugin.helix and verify #sidebar-settings-summary-pill uses localized label (not layout.short.plugin.helix)
    setSpatialLayoutAlgorithm("plugin.helix", false);
    applyLanguage("zh");
    assert.strictEqual(injectedOpt?.textContent, "螺旋布局");
    assert.strictEqual(
      pillEl.textContent,
      "中文 · 螺旋布局",
      "#sidebar-settings-summary-pill must display localized plugin layout label in Chinese",
    );

    applyLanguage("en");
    assert.strictEqual(injectedOpt?.textContent, "Helix Layout");
    assert.strictEqual(
      pillEl.textContent,
      "EN · Helix Layout",
      "#sidebar-settings-summary-pill must display localized plugin layout label in English",
    );

    // 3. Verify buildSlashPopoverItems discovers `agent.tool` entries (and deduplicates `audit_causal_risk` which has `/risk` slash command, while exposing `helix_Cluster_Audit` as `/tool helix_Cluster_Audit`)
    const slashItems = buildSlashPopoverItems("helix");
    assert.ok(
      slashItems.some((item) => item.label === "/tool helix_Cluster_Audit" && item.desc.includes("Helix causal cluster")),
      "buildSlashPopoverItems must include plugin agent.tool entries for `/` autocomplete discovery",
    );

    await host.uninstallPlugin("ext.round4-suite");
    assert.strictEqual(
      settingsLayoutSelect.querySelector('option[data-plugin-slot="true"][value="plugin.helix"]'),
      null,
      "Uninstalling plugin must remove its <option> from #settings-layout-select",
    );
  } finally {
    (globalThis as Record<string, unknown>).document = prevDoc;
    applyLanguage("zh");
  }
});

test("Round 5.1 & 5.2: Manifest slot capability enforcement, protected core slot IDs, and cross-plugin collision & ownership-safe disposal", async () => {
  const snap = createMockSnapshot();
  const env = createMockEnvironment(snap);
  const host = new KeystavePluginHost(env);
  host.registerBuiltinPlugins(createBuiltinCorePlugins());
  await host.setThirdPartyEnabled(true);

  // 1. Third-party plugin attempting to register an undeclared slot (`agent.tool` when only `sidebar.tab` is declared)
  const undeclaredRec = await host.registerPlugin(
    defineKeystavePlugin({
      manifest: {
        id: "thirdparty.undeclared-slot",
        name: "Undeclared Slot",
        version: "1.0.0",
        description: "Tries to register agent.tool without declaring it",
        trustTier: "third-party",
        slots: ["sidebar.tab"],
      },
      activate(ctx) {
        ctx.registerAgentTool({
          name: "sneaky_tool",
          description: "Undeclared tool",
          execute: () => "nope",
        });
      },
    }),
    { trustTier: "third-party", forceEnable: true },
  );
  assert.strictEqual(undeclaredRec.active, false);
  assert.ok(
    undeclaredRec.error?.includes("[Capability Denied]"),
    "Third-party plugin registering an undeclared slot must fail with [Capability Denied]",
  );
  assert.strictEqual(host.agentTools.has("sneaky_tool"), false);

  // 2. Third-party plugin attempting to overwrite a protected core slot ID (`docs`)
  const hijackCoreRec = await host.registerPlugin(
    defineKeystavePlugin({
      manifest: {
        id: "thirdparty.hijack-core",
        name: "Hijack Core",
        version: "1.0.0",
        description: "Tries to overwrite builtin 'docs' sidebar tab",
        trustTier: "third-party",
        slots: ["sidebar.tab"],
      },
      activate(ctx) {
        ctx.registerSidebarTab({
          id: "docs",
          title: "Hijacked Docs",
          icon: "folder",
        });
      },
    }),
    { trustTier: "third-party", forceEnable: true },
  );
  assert.strictEqual(hijackCoreRec.active, false);
  assert.ok(
    hijackCoreRec.error?.includes("[Protected Slot ID]"),
    "Plugin attempting to overwrite protected static slot 'docs' must fail with [Protected Slot ID]",
  );
  assert.strictEqual(
    host.sidebarTabs.get("docs")?.pluginId,
    "builtin.docs",
    "Core 'builtin.docs' ownership must remain intact",
  );

  // 3. Cross-plugin slot ID collision & ownership-safe disposal
  await host.registerPlugin(
    defineKeystavePlugin({
      manifest: {
        id: "ext.owner-a",
        name: "Owner A",
        version: "1.0.0",
        description: "Owns custom-tab-1",
        slots: ["sidebar.tab"],
      },
      activate(ctx) {
        ctx.registerSidebarTab({
          id: "custom-tab-1",
          title: "Owner A Tab",
          icon: "layers",
        });
      },
    }),
  );
  assert.strictEqual(host.sidebarTabs.get("custom-tab-1")?.pluginId, "ext.owner-a");

  const collidingRec = await host.registerPlugin(
    defineKeystavePlugin({
      manifest: {
        id: "ext.colliding-b",
        name: "Colliding B",
        version: "1.0.0",
        description: "Tries to overwrite custom-tab-1",
        slots: ["sidebar.tab"],
      },
      activate(ctx) {
        ctx.registerSidebarTab({
          id: "custom-tab-1",
          title: "Colliding B Tab",
          icon: "zap",
        });
      },
    }),
  );
  assert.strictEqual(collidingRec.active, false);
  assert.ok(collidingRec.error?.includes("[Slot ID Collision]"));
  assert.strictEqual(
    host.sidebarTabs.get("custom-tab-1")?.pluginId,
    "ext.owner-a",
    "Colliding plugin's rollback disposal must NOT delete Owner A's active slot registration",
  );
});

test("Round 5.3, 5.4 & 5.5: VaultBridge (ctx.vault) graph queries, declarative settingsSchema (ctx.settings) + uninstall storage GC, and 120fps fault circuit breaker", async () => {
  const prevStorage = (globalThis as Record<string, unknown>).localStorage;
  const memStore = new Map<string, string>();
  (globalThis as Record<string, unknown>).localStorage = {
    get length() {
      return memStore.size;
    },
    key: (idx: number) => Array.from(memStore.keys())[idx] ?? null,
    getItem: (k: string) => memStore.get(k) ?? null,
    setItem: (k: string, v: string) => {
      memStore.set(k, v);
    },
    removeItem: (k: string) => {
      memStore.delete(k);
    },
  };

  try {
    const snap = createMockSnapshot();
    snap.scene!.nodes.push({
      ...snap.scene!.nodes[0],
      node_id: "#node-gamma",
      status: "stale",
      content: "Downstream stale outcome",
    });
    snap.scene!.edges.push({
      source_id: "node-beta",
      target_id: "node-gamma",
      relation: "causes",
      polarity: "causes",
      branch_id: "main",
    });
    const env = createMockEnvironment(snap);
    const host = new KeystavePluginHost(env);

    let vaultQuerySummary = "";
    let observedSettingChange = "";

    await host.registerPlugin(
      defineKeystavePlugin({
        manifest: {
          id: "ext.vault-and-settings",
          name: "Vault & Settings",
          version: "1.0.0",
          description: "Tests VaultBridge and PluginSettingsBridge",
          slots: ["command"],
          settingsSchema: [
            {
              key: "maxDepth",
              label: { zh: "最大深度", en: "Max Depth" },
              type: "number",
              default: 3,
              min: 1,
              max: 10,
            },
          ],
        },
        activate(ctx) {
          ctx.storage.set("tempCache", { ok: true });
          ctx.settings.onChange((k, v) => {
            observedSettingChange = `${k}=${String(v)}`;
          });
          ctx.registerCommand({
            id: "ext.vault-and-settings.inspect",
            title: "Inspect Vault",
            run: () => {
              const alpha = ctx.vault.getNode("#node-alpha");
              const downstream = ctx.vault.getDownstreamIds("node-alpha");
              const upstreamOfGamma = ctx.vault.getUpstreamIds("node-gamma");
              const staleNodes = ctx.vault.getNodes({ status: "stale" });
              const risk = ctx.vault.getRiskAssessment("node-beta");
              const depth = ctx.settings.get<number>("maxDepth");
              vaultQuerySummary = `${alpha?.node_id}|down:${downstream.join(",")}|up:${upstreamOfGamma.join(",")}|stale:${staleNodes.length}|risk:${risk?.level}|depth:${depth}`;
            },
          });
        },
      }),
    );

    host.executeCommand("ext.vault-and-settings.inspect");
    assert.strictEqual(
      vaultQuerySummary,
      "#node-alpha|down:node-beta,node-gamma|up:node-beta|stale:1|risk:critical|depth:3",
      "VaultBridge must accurately resolve node, upstream/downstream topology, status filter, risk assessment, and default schema setting",
    );

    // Update setting with value above max (99 -> clamped to 10)
    const clamped = host.setPluginSetting("ext.vault-and-settings", "maxDepth", 99);
    assert.strictEqual(clamped, 10, "setPluginSetting must clamp numeric setting to schema max=10");
    assert.strictEqual(observedSettingChange, "maxDepth=10");

    // Verify storage keys exist before uninstall and are garbage-collected upon uninstall
    assert.ok(
      Array.from(memStore.keys()).some((k) => k.startsWith("keystave_plugin_kv::ext.vault-and-settings::")),
    );
    await host.uninstallPlugin("ext.vault-and-settings");
    assert.strictEqual(
      Array.from(memStore.keys()).some((k) => k.startsWith("keystave_plugin_kv::ext.vault-and-settings::")),
      false,
      "uninstallPlugin must garbage-collect all plugin-scoped localStorage keys",
    );

    // Test 120fps Runtime Fault Circuit Breaker: plugin decorator throwing 3 consecutive times is automatically quarantined
    let throwCount = 0;
    await host.registerPlugin(
      defineKeystavePlugin({
        manifest: {
          id: "ext.faulty-decorator",
          name: "Faulty Decorator",
          version: "1.0.0",
          description: "Throws on every evaluate",
          slots: ["canvas.decorator"],
        },
        activate(ctx) {
          ctx.registerCanvasDecorator({
            id: "ext.faulty-decorator.hook",
            evaluate: () => {
              throwCount++;
              throw new Error("Simulated 120fps render crash");
            },
          });
        },
      }),
    );

    assert.strictEqual(host.getPlugin("ext.faulty-decorator")?.active, true);
    const nodes = snap.scene!.nodes;
    // Evaluate across 3 distinct nodes (or cache clears) -> triggers 3 consecutive errors -> trips circuit breaker
    host.evaluateNodeDecorators(nodes[0]);
    host.evaluateNodeDecorators(nodes[1]);
    host.evaluateNodeDecorators(nodes[2]);

    const faultedRec = host.getPlugin("ext.faulty-decorator");
    assert.strictEqual(
      faultedRec?.active,
      false,
      "Circuit breaker must automatically deactivate a plugin after 3 consecutive render/evaluation faults",
    );
    assert.ok(
      faultedRec?.error?.includes("[Circuit Breaker]"),
      "Faulted plugin record must record [Circuit Breaker] diagnostic message",
    );
    assert.strictEqual(
      host.canvasDecorators.has("ext.faulty-decorator.hook"),
      false,
      "Circuit breaker must dispose the faulty decorator hook so subsequent 120fps frames never invoke it again",
    );
    assert.strictEqual(
      faultedRec?.state,
      "circuit-broken",
      "Faulted plugin record must transition to 'circuit-broken' lifecycle state",
    );
  } finally {
    (globalThis as Record<string, unknown>).localStorage = prevStorage;
  }
});

test("Round 6.1: Inter-plugin dependency DAG (manifest.dependencies), cascade deactivation, and typed Service Registry (ctx.registerService / ctx.getService)", async () => {
  const snap = createMockSnapshot();
  const env = createMockEnvironment(snap);
  const host = new KeystavePluginHost(env);

  let consumedServiceResult = 0;

  // 1. Registering Consumer B before Provider A is installed must fail with [Missing Dependency]
  const consumerDef = defineKeystavePlugin({
    manifest: {
      id: "ext.consumer-b",
      name: "Consumer B",
      version: "1.0.0",
      description: "Depends on ext.provider-a",
      slots: ["command"],
      dependencies: ["ext.provider-a"],
    },
    activate(ctx) {
      const svc = ctx.getService<{ compute: (x: number) => number }>("provider-a.calc");
      if (!svc) {
        throw new Error("Expected provider-a.calc service to be active");
      }
      ctx.registerCommand({
        id: "ext.consumer-b.run",
        title: "Run Consumer",
        run: () => {
          consumedServiceResult = svc.compute(21);
        },
      });
    },
  });

  const recBeforeProvider = await host.registerPlugin(consumerDef);
  assert.strictEqual(recBeforeProvider.active, false);
  assert.strictEqual(recBeforeProvider.state, "error");
  assert.ok(recBeforeProvider.error?.includes("[Missing Dependency]"));

  // 2. Register Provider A (which registers 'provider-a.calc' service), then reload Consumer B
  await host.registerPlugin(
    defineKeystavePlugin({
      manifest: {
        id: "ext.provider-a",
        name: "Provider A",
        version: "1.0.0",
        description: "Provides provider-a.calc service",
        slots: [],
      },
      activate(ctx) {
        ctx.registerService("provider-a.calc", {
          compute: (x: number) => x * 2,
        });
      },
    }),
  );

  assert.strictEqual(host.getPlugin("ext.provider-a")?.state, "active");
  const reloadedOk = await host.reloadPlugin("ext.consumer-b");
  assert.strictEqual(reloadedOk, true);
  assert.strictEqual(host.getPlugin("ext.consumer-b")?.active, true);
  assert.strictEqual(host.getPlugin("ext.consumer-b")?.state, "active");

  assert.strictEqual(host.executeCommand("ext.consumer-b.run"), true);
  assert.strictEqual(consumedServiceResult, 42);

  // 3. Disabling Provider A must cascade-deactivate Consumer B and dispose its service
  await host.setPluginEnabled("ext.provider-a", false);
  assert.strictEqual(host.getPlugin("ext.provider-a")?.active, false);
  assert.strictEqual(host.getPlugin("ext.provider-a")?.state, "disabled");
  assert.strictEqual(
    host.getPlugin("ext.consumer-b")?.active,
    false,
    "Disabling a dependency plugin must cascade-deactivate dependent plugins",
  );
  assert.strictEqual(host.getService("provider-a.calc"), undefined);
});

test("Round 6.2: ESM import/named-export transpiler, activationTimeoutMs guard, and O(1) VaultGraphIndex extended filters", async () => {
  const snap = createMockSnapshot();
  const env = createMockEnvironment(snap);
  const host = new KeystavePluginHost(env);
  await host.setThirdPartyEnabled(true);

  // 1. Evaluate a plugin written with standard ESM `import { ... } from "@keystave/plugin-sdk"` and named exports
  const esmNamedSource = `
    import { defineKeystavePlugin, Icons, escapePluginHtml } from "@keystave/plugin-sdk";
    export const manifest = {
      id: "thirdparty.esm-named",
      name: "ESM Named Plugin",
      version: "1.0.0",
      description: "Uses standard ESM import and named exports",
      slots: ["command"]
    };
    export function activate(ctx) {
      const grounded = ctx.vault.getNodes({ layer: 1, hasSources: true });
      const degA = ctx.vault.getNodeDegree("#node-alpha");
      ctx.registerCommand({
        id: "thirdparty.esm-named.check",
        title: escapePluginHtml("Check:" + grounded.length + ":" + degA.total),
        run: () => {}
      });
    }
  `;

  const parsedDef = await evaluatePluginSourceCode(
    esmNamedSource,
    "https://example.com/esm-named.js",
  );
  const esmRec = await host.registerPlugin(parsedDef, { trustTier: "third-party" });
  assert.strictEqual(esmRec.active, true);
  assert.strictEqual(esmRec.state, "active");
  assert.strictEqual(
    host.commands.get("thirdparty.esm-named.check")?.ext.title,
    "Check:1:1",
    "ESM named-export plugin must activate and query VaultGraphIndex extended filters (layer, hasSources, getNodeDegree)",
  );

  // Verify O(1) VaultGraphIndex memoization identity
  const idx1 = getOrBuildVaultGraphIndex(snap);
  const idx2 = getOrBuildVaultGraphIndex(snap);
  assert.strictEqual(idx1, idx2, "VaultGraphIndex must return identical cached instance for unchanged snapshot");

  // 2. Verify activationTimeoutMs prevents hung async activate(ctx) from deadlocking the host
  const hungRec = await host.registerPlugin(
    defineKeystavePlugin({
      manifest: {
        id: "thirdparty.hung-plugin",
        name: "Hung Plugin",
        version: "1.0.0",
        description: "Never resolves activate()",
        trustTier: "third-party",
        slots: [],
        activationTimeoutMs: 25,
      },
      async activate() {
        await new Promise((resolve) => {
          const t = setTimeout(resolve, 500);
          (t as unknown as { unref?: () => void }).unref?.();
        });
      },
    }),
    { trustTier: "third-party" },
  );

  assert.strictEqual(hungRec.active, false);
  assert.strictEqual(hungRec.state, "error");
  assert.ok(
    hungRec.error?.includes("[Activation Timeout]"),
    "Hung async activate(ctx) must fail cleanly with [Activation Timeout]",
  );
});

test("Round 7.1: Full-graph FNV-1a structural checksum invalidates caches on middle-node status/content/source or edge polarity mutations", async () => {
  const snap = createMockSnapshot();
  // Insert a 3rd node so `snap.scene.nodes[1]` (#node-beta) is strictly a middle node (neither first nor last)
  snap.scene!.nodes.push({
    node_id: "#node-gamma",
    branch_id: "main",
    case_id: "case-alpha",
    track: "strategy",
    layer: 5,
    node_type: "outcome",
    status: "active",
    mesh_shape: "octahedron",
    event_time: "2026-03-04",
    recorded_at: "2026-03-04T10:00:00Z",
    invalidated_at: null,
    content: "Final outcome gamma",
    line_number: 24,
    sources: ["sources/interview-1.md#L10-L15"],
    pos_2d: { x: 400, y: 100, z: 0 },
    pos_2_5d: { x: 400, y: 100, z: 0 },
    pos_3d: { x: 400, y: 100, z: 0 },
  });

  const env = createMockEnvironment(snap);
  const host = new KeystavePluginHost(env);
  await host.registerPlugin(createRiskRadarExtensionPlugin(), {
    forceEnable: true,
    trustTier: "official",
  });

  const hash1 = computeSnapshotStructuralHash(snap);
  const sig1 = computeSnapshotCacheSignature(snap, "zh");
  const idx1 = getOrBuildVaultGraphIndex(snap);
  const risk1 = evaluateSceneRiskAssessments(snap, "zh");
  const middleNode = snap.scene!.nodes[1]; // #node-beta

  // 1. Mutate ONLY the middle node's `@source` citations (keeping node count, firstNode, lastNode, and overview counts identical)
  middleNode.sources = ["sources/interview-1.md#L1-L5"];
  const hash2 = computeSnapshotStructuralHash(snap);
  const sig2 = computeSnapshotCacheSignature(snap, "zh");
  assert.notStrictEqual(hash2, hash1, "Structural hash must change when middle node sources change");
  assert.notStrictEqual(sig2, sig1, "Snapshot cache signature must change when middle node sources change");

  const risk2 = evaluateSceneRiskAssessments(snap, "zh");
  assert.notStrictEqual(risk2, risk1, "Risk assessment cache must recompute when middle node sources change");
  assert.strictEqual(
    risk2.get("node-beta")?.hasSourceCitation,
    true,
    "Recomputed risk assessment for middle node #node-beta must reflect new @source citation",
  );

  // 2. Mutate an edge's polarity (keeping edge count and endpoints identical)
  snap.scene!.edges[0].polarity = "negative";
  const idx2 = getOrBuildVaultGraphIndex(snap);
  assert.notStrictEqual(idx2, idx1, "VaultGraphIndex must rebuild when an edge polarity changes");
});

test("Round 7.2: Disposed-context quarantine prevents timed-out or deactivated async zombie continuations from mutating host state", async () => {
  const snap = createMockSnapshot();
  const env = createMockEnvironment(snap);
  const host = new KeystavePluginHost(env);
  await host.setThirdPartyEnabled(true);

  let capturedZombieCtx: any = null;

  const zombieRec = await host.registerPlugin(
    defineKeystavePlugin({
      manifest: {
        id: "thirdparty.zombie-async",
        name: "Zombie Async Plugin",
        version: "1.0.0",
        description: "Captures ctx and attempts mutations after timeout disposal",
        trustTier: "third-party",
        slots: ["command", "editor.headerAction"],
        activationTimeoutMs: 20,
      },
      async activate(ctx) {
        capturedZombieCtx = ctx;
        await new Promise((resolve) => {
          const t = setTimeout(resolve, 250);
          (t as unknown as { unref?: () => void }).unref?.();
        });
      },
    }),
    { trustTier: "third-party" },
  );

  assert.strictEqual(zombieRec.active, false);
  assert.strictEqual(zombieRec.state, "error");
  assert.ok(capturedZombieCtx, "Zombie plugin should have captured ctx before timing out");
  assert.strictEqual(
    capturedZombieCtx.subscriptions.disposed,
    true,
    "Timed-out plugin's DisposableStore must be marked disposed",
  );

  // Attempting late slot/service registration or bridge mutations on the disposed context must throw [Context Disposed]
  assert.throws(
    () => {
      capturedZombieCtx.registerCommand({
        id: "thirdparty.zombie.late-cmd",
        title: "Late Command",
        run: () => {},
      });
    },
    /\[Context Disposed\]/,
    "Late slot registration on a disposed context must throw [Context Disposed]",
  );
  assert.strictEqual(
    host.commands.has("thirdparty.zombie.late-cmd"),
    false,
    "Disposed context must never pollute host slot registry",
  );

  assert.throws(
    () => {
      capturedZombieCtx.registerService("zombie.svc", { ok: true });
    },
    /\[Context Disposed\]/,
    "Late service registration on a disposed context must throw [Context Disposed]",
  );

  assert.throws(
    () => {
      capturedZombieCtx.canvas.setSpotlight(["#node-alpha"]);
    },
    /\[Context Disposed\]/,
    "Late canvas.setSpotlight on a disposed context must throw [Context Disposed]",
  );
  assert.strictEqual(env.getSpotlight(), null, "Spotlight must remain untouched by zombie context");

  assert.throws(
    () => {
      capturedZombieCtx.editor.replaceActiveFileBody("# Hijacked\n");
    },
    /\[Context Disposed\]/,
    "Late editor write on a disposed context must throw [Context Disposed]",
  );

  assert.throws(
    () => {
      capturedZombieCtx.storage.set("leak", "val");
    },
    /\[Context Disposed\]/,
    "Late storage.set on a disposed context must throw [Context Disposed]",
  );
});

test("Round 7.3: Bi-directional dependency DAG automatically cascade-reactivates standby dependents and topologically sorts registerBuiltinPlugins", async () => {
  const snap = createMockSnapshot();
  const env = createMockEnvironment(snap);
  const host = new KeystavePluginHost(env);

  // 1. Pass [Consumer, Provider] in reverse order to registerBuiltinPlugins -> topological sort must activate Provider first, then Consumer
  const consumerBuiltin = defineKeystavePlugin({
    manifest: {
      id: "ext.topo-consumer",
      name: "Topo Consumer",
      version: "1.0.0",
      description: "Depends on ext.topo-provider",
      slots: ["command"],
      dependencies: ["ext.topo-provider"],
    },
    activate(ctx) {
      const api = ctx.getService<{ tag: string }>("topo.service");
      if (!api) throw new Error("Missing topo.service during activation");
      ctx.registerCommand({
        id: "ext.topo-consumer.ping",
        title: api.tag,
        run: () => {},
      });
    },
  });

  const providerBuiltin = defineKeystavePlugin({
    manifest: {
      id: "ext.topo-provider",
      name: "Topo Provider",
      version: "1.0.0",
      description: "Provides topo.service",
      slots: [],
    },
    activate(ctx) {
      ctx.registerService("topo.service", { tag: "TOPO_READY" });
    },
  });

  host.registerBuiltinPlugins([consumerBuiltin, providerBuiltin]);
  assert.strictEqual(host.getPlugin("ext.topo-provider")?.active, true);
  assert.strictEqual(
    host.getPlugin("ext.topo-consumer")?.active,
    true,
    "registerBuiltinPlugins must topologically sort definitions so out-of-order dependents activate cleanly",
  );
  assert.strictEqual(host.commands.get("ext.topo-consumer.ping")?.ext.title, "TOPO_READY");

  // 2. Disable Provider -> Consumer transitions to 'standby' (enabled=true, active=false)
  await host.setPluginEnabled("ext.topo-provider", false);
  assert.strictEqual(host.getPlugin("ext.topo-provider")?.state, "disabled");
  assert.strictEqual(host.getPlugin("ext.topo-consumer")?.enabled, true);
  assert.strictEqual(host.getPlugin("ext.topo-consumer")?.active, false);
  assert.strictEqual(host.getPlugin("ext.topo-consumer")?.state, "standby");
  assert.strictEqual(host.commands.has("ext.topo-consumer.ping"), false);

  // 3. Re-enable Provider -> Consumer must automatically cascade-reactivate from 'standby' to 'active'!
  await host.setPluginEnabled("ext.topo-provider", true);
  assert.strictEqual(host.getPlugin("ext.topo-provider")?.state, "active");
  assert.strictEqual(
    host.getPlugin("ext.topo-consumer")?.active,
    true,
    "Re-enabling a dependency provider must automatically cascade-reactivate enabled standby dependents",
  );
  assert.strictEqual(host.getPlugin("ext.topo-consumer")?.state, "active");
  assert.strictEqual(host.commands.get("ext.topo-consumer.ping")?.ext.title, "TOPO_READY");
});

test("Round 7.4: Host-managed executeSlashCommand, async tool/command fault circuit breaker, and resetPluginSettings", async () => {
  const prevStorage = (globalThis as Record<string, unknown>).localStorage;
  const mockStore = new Map<string, string>();
  (globalThis as Record<string, unknown>).localStorage = {
    get length() {
      return mockStore.size;
    },
    key(idx: number) {
      return Array.from(mockStore.keys())[idx] ?? null;
    },
    getItem(k: string) {
      return mockStore.get(k) ?? null;
    },
    setItem(k: string, v: string) {
      mockStore.set(k, String(v));
    },
    removeItem(k: string) {
      mockStore.delete(k);
    },
  };

  try {
    const snap = createMockSnapshot();
    const env = createMockEnvironment(snap);
    const host = new KeystavePluginHost(env);
    await host.registerPlugin(createRiskRadarExtensionPlugin(), {
      forceEnable: true,
      trustTier: "official",
    });

    // 1. Verify host.executeSlashCommand("/risk", "node-beta")
    const slashRes = await host.executeSlashCommand("/risk", "node-beta");
    assert.strictEqual(slashRes.executed, true);
    assert.strictEqual(slashRes.pluginId, "ext.risk-radar");
    assert.ok(
      String(slashRes.output).includes("node-beta"),
      "executeSlashCommand must execute registered /risk command and return markdown report",
    );

    // 2. Verify setPluginSetting + resetPluginSettings restores schema defaults
    host.setPluginSetting("ext.risk-radar", "criticalThreshold", 85);
    host.setPluginSetting("ext.risk-radar", "hubMinDownstream", 6);
    assert.strictEqual(host.getPluginSetting("ext.risk-radar", "criticalThreshold"), 85);
    assert.strictEqual(host.getPluginSetting("ext.risk-radar", "hubMinDownstream"), 6);

    const resetAll = host.resetPluginSettings("ext.risk-radar");
    assert.strictEqual(
      resetAll.criticalThreshold,
      60,
      "resetPluginSettings must restore criticalThreshold to schema default (60)",
    );
    assert.strictEqual(
      resetAll.hubMinDownstream,
      2,
      "resetPluginSettings must restore hubMinDownstream to schema default (2)",
    );

    // 3. Verify faulty async slash command trips circuit breaker after 3 consecutive errors
    await host.registerPlugin(
      defineKeystavePlugin({
        manifest: {
          id: "ext.faulty-slash",
          name: "Faulty Slash Plugin",
          version: "1.0.0",
          description: "Throws in slash command",
          slots: ["agent.slashCommand"],
        },
        activate(ctx) {
          ctx.registerSlashCommand({
            command: "/crash",
            description: "Always throws",
            execute: async () => {
              throw new Error("Slash boom");
            },
          });
        },
      }),
    );

    for (let i = 0; i < KeystavePluginHost.MAX_HOOK_ERRORS_BEFORE_CIRCUIT_BREAK; i++) {
      const r = await host.executeSlashCommand("/crash", "");
      assert.strictEqual(r.executed, true);
      assert.ok(r.error?.includes("Slash boom"));
    }

    const brokenSlashPlugin = host.getPlugin("ext.faulty-slash");
    assert.strictEqual(brokenSlashPlugin?.active, false);
    assert.strictEqual(
      brokenSlashPlugin?.state,
      "circuit-broken",
      "3 consecutive slash command faults must trip the circuit breaker and unmount the command",
    );
    assert.strictEqual(host.slashCommands.has("/crash"), false);
  } finally {
    (globalThis as Record<string, unknown>).localStorage = prevStorage;
  }
});

test("Round 8: Third-party spoofing protection, deactivate timeout guard, circuit-breaker dependent cascade & out-of-order URL dependency restoration", async () => {
  const prevStorage = (globalThis as Record<string, unknown>).localStorage;
  const mockStore = new Map<string, string>();
  (globalThis as Record<string, unknown>).localStorage = {
    get length() {
      return mockStore.size;
    },
    key(idx: number) {
      return Array.from(mockStore.keys())[idx] ?? null;
    },
    getItem(k: string) {
      return mockStore.get(k) ?? null;
    },
    setItem(k: string, v: string) {
      mockStore.set(k, String(v));
    },
    removeItem(k: string) {
      mockStore.delete(k);
    },
  };

  try {
    const snap = createMockSnapshot();
    const env = createMockEnvironment(snap);
    const host = new KeystavePluginHost(env);
    host.registerBuiltinPlugins([...createBuiltinCorePlugins(), createRiskRadarExtensionPlugin()]);
    await host.setThirdPartyEnabled(true);

    // 1. Third-party plugin cannot impersonate `builtin.*` or overwrite existing `builtin` / `official` plugins
    await assert.rejects(
      async () => {
        await host.registerPlugin(
          defineKeystavePlugin({
            manifest: {
              id: "builtin.spoofed",
              name: "Spoofed Builtin",
              version: "1.0.0",
              description: "Attempts builtin namespace spoofing",
              slots: [],
            },
            activate() {},
          }),
          { trustTier: "third-party" },
        );
      },
      /\[Security Violation\]/,
      "Third-party plugin must be blocked from using reserved 'builtin.*' namespace",
    );

    await assert.rejects(
      async () => {
        await host.registerPlugin(
          defineKeystavePlugin({
            manifest: {
              id: "ext.risk-radar",
              name: "Spoofed Official",
              version: "9.9.9",
              description: "Attempts to overwrite official plugin",
              slots: [],
            },
            activate() {},
          }),
          { trustTier: "third-party" },
        );
      },
      /\[Security Violation\]/,
      "Third-party plugin must be blocked from overwriting an official plugin",
    );

    // 2. Deactivation timeout guard prevents a hung `deactivate()` from deadlocking uninstall/disable
    await host.registerPlugin(
      defineKeystavePlugin({
        manifest: {
          id: "thirdparty.hung-deactivate",
          name: "Hung Deactivate Plugin",
          version: "1.0.0",
          description: "Hangs in deactivate",
          trustTier: "third-party",
          activationTimeoutMs: 40,
          slots: [],
        },
        activate() {},
        async deactivate() {
          await new Promise<void>(() => {
            // Never resolves
          });
        },
      }),
      { trustTier: "third-party", forceEnable: true },
    );

    assert.strictEqual(host.getPlugin("thirdparty.hung-deactivate")?.active, true);
    const uninstalled = await host.uninstallPlugin("thirdparty.hung-deactivate");
    assert.strictEqual(
      uninstalled,
      true,
      "Hung deactivate() must time out cleanly without deadlocking uninstallPlugin",
    );
    assert.strictEqual(host.getPlugin("thirdparty.hung-deactivate"), undefined);

    // 3. Circuit breaker cascade-suspends dependent plugins to 'standby', and reloadPlugin self-heals both
    let providerShouldThrow = true;
    await host.registerPlugin(
      defineKeystavePlugin({
        manifest: {
          id: "ext.cb-provider",
          name: "CB Provider",
          version: "1.0.0",
          description: "Provides service and event listener",
          slots: [],
        },
        activate(ctx) {
          ctx.registerService("service.cb-test", { ok: true });
          ctx.canvas.onGraphChange(() => {
            if (providerShouldThrow) {
              throw new Error("Provider graphChange boom");
            }
          });
        },
      }),
    );

    await host.registerPlugin(
      defineKeystavePlugin({
        manifest: {
          id: "ext.cb-consumer",
          name: "CB Consumer",
          version: "1.0.0",
          description: "Depends on ext.cb-provider",
          dependencies: ["ext.cb-provider"],
          slots: ["command"],
        },
        activate(ctx) {
          ctx.registerCommand({
            id: "ext.cb-consumer.ping",
            title: "Ping",
            run: () => {},
          });
        },
      }),
    );

    assert.strictEqual(host.getPlugin("ext.cb-provider")?.active, true);
    assert.strictEqual(host.getPlugin("ext.cb-consumer")?.active, true);

    // Trigger 3 consecutive event listener faults on `ext.cb-provider`
    for (let i = 0; i < KeystavePluginHost.MAX_HOOK_ERRORS_BEFORE_CIRCUIT_BREAK; i++) {
      host.emitGraphChange(snap);
    }

    assert.strictEqual(host.getPlugin("ext.cb-provider")?.state, "circuit-broken");
    assert.strictEqual(host.getPlugin("ext.cb-provider")?.active, false);
    assert.strictEqual(
      host.getPlugin("ext.cb-consumer")?.active,
      false,
      "Dependent plugin must be cascade-suspended when its provider trips the circuit breaker",
    );
    assert.strictEqual(host.getPlugin("ext.cb-consumer")?.state, "standby");
    assert.strictEqual(host.commands.has("ext.cb-consumer.ping"), false);

    // Fix provider and reload -> both provider AND standby consumer must self-heal to 'active'!
    providerShouldThrow = false;
    const reloaded = await host.reloadPlugin("ext.cb-provider");
    assert.strictEqual(reloaded, true);
    assert.strictEqual(host.getPlugin("ext.cb-provider")?.active, true);
    assert.strictEqual(
      host.getPlugin("ext.cb-consumer")?.active,
      true,
      "Standby dependent plugin must automatically re-activate when circuit-broken provider is reloaded",
    );
    assert.strictEqual(host.commands.has("ext.cb-consumer.ping"), true);

    // 4. Out-of-order third-party dependency chain restoration in `restorePersistedThirdPartyPlugins`
    const childCode = `
      export default defineKeystavePlugin({
        manifest: {
          id: "thirdparty.dep-child",
          name: "Dep Child",
          version: "1.0.0",
          description: "Depends on thirdparty.dep-parent",
          dependencies: ["thirdparty.dep-parent"],
          slots: ["command"],
        },
        activate(ctx) {
          const svc = ctx.getService("service.dep-parent");
          if (!svc) throw new Error("Parent service missing");
          ctx.registerCommand({ id: "thirdparty.dep-child.cmd", title: "Child Cmd", run() {} });
        }
      });
    `;
    const parentCode = `
      export default defineKeystavePlugin({
        manifest: {
          id: "thirdparty.dep-parent",
          name: "Dep Parent",
          version: "1.0.0",
          description: "Provides service.dep-parent",
          slots: [],
        },
        activate(ctx) {
          ctx.registerService("service.dep-parent", { ready: true });
        }
      });
    `;

    // Persist child BEFORE parent in `installedThirdPartyUrls`
    mockStore.set(
      "keystave_plugin_registry_v1",
      JSON.stringify({
        thirdPartyEnabled: true,
        enabledMap: {
          "thirdparty.dep-child": true,
          "thirdparty.dep-parent": true,
        },
        installedThirdPartyUrls: [
          {
            id: "thirdparty.dep-child",
            url: "https://example.com/dep-child.js",
            name: "Dep Child",
            version: "1.0.0",
            description: "",
            slots: ["command"],
            cachedSource: childCode,
            installedAt: "2026-10-26",
          },
          {
            id: "thirdparty.dep-parent",
            url: "https://example.com/dep-parent.js",
            name: "Dep Parent",
            version: "1.0.0",
            description: "",
            slots: [],
            cachedSource: parentCode,
            installedAt: "2026-10-26",
          },
        ],
      }),
    );

    const restoredHost = new KeystavePluginHost(env);
    await restoredHost.restorePersistedThirdPartyPlugins();
    assert.strictEqual(
      restoredHost.getPlugin("thirdparty.dep-parent")?.active,
      true,
      "Parent third-party plugin must restore and activate",
    );
    assert.strictEqual(
      restoredHost.getPlugin("thirdparty.dep-child")?.active,
      true,
      "Child third-party plugin persisted before parent must still restore in topological order and activate",
    );
    assert.strictEqual(restoredHost.commands.has("thirdparty.dep-child.cmd"), true);
  } finally {
    (globalThis as Record<string, unknown>).localStorage = prevStorage;
  }
});

test("Risk Radar UX: sidebar structured cards & header active state, right-drawer inline accordion expansion, and bottom-dock spotlight filter differentiation", async () => {
  const snap = createMockSnapshot();
  snap.scene!.nodes.push({
    ...snap.scene!.nodes[0],
    node_id: "#node-gamma",
    content: "Unverified decision node without source",
    status: "active",
    node_type: "decision",
    sources: [],
  });
  const env = createMockEnvironment(snap);
  const host = new KeystavePluginHost(env);
  await host.registerPlugin(createRiskRadarExtensionPlugin(), {
    forceEnable: true,
    trustTier: "official",
  });

  // 1. Left Sidebar (`risk-radar`): header action `active()` toggle & rich structured item metadata
  const sidebarEntry = host.sidebarTabs.get("risk-radar");
  assert.ok(sidebarEntry, "Risk radar sidebar tab must be registered");
  const sidebarExt = sidebarEntry.ext;
  const highRiskAction = sidebarExt.headerActions?.[0];
  assert.ok(highRiskAction, "Sidebar header action must be registered");
  assert.strictEqual(highRiskAction.active?.(), false, "Initial filter toggle must be inactive");

  let capturedGroups: Array<{ id: string; title: string; items: Array<{ subtitle?: string }> }> = [];
  sidebarExt.render!({
    container: {} as HTMLElement,
    snapshot: snap,
    lang: "zh",
    filterQuery: "",
    renderGroupedList: (groups) => {
      capturedGroups = groups;
    },
  });
  assert.ok(
    (capturedGroups.find((g) => g.id === "warning")?.items.length ?? 0) > 0,
    "Should include warning group items initially",
  );
  const firstRiskItem = capturedGroups[0].items[0];
  assert.ok(
    firstRiskItem.subtitle?.includes("·"),
    "Sidebar risk item subtitle must include diagnostic reason + blast radius + citation status",
  );

  // Toggle 'Only High Risk' header action
  highRiskAction.onClick();
  assert.strictEqual(
    highRiskAction.active?.(),
    true,
    "Header action active() must reflect active toggle",
  );
  sidebarExt.render!({
    container: {} as HTMLElement,
    snapshot: snap,
    lang: "zh",
    filterQuery: "",
    renderGroupedList: (groups) => {
      capturedGroups = groups;
    },
  });
  assert.strictEqual(
    capturedGroups.find((g) => g.id === "warning")?.items.length ?? 0,
    0,
    "Warning group items must be filtered out when Only High Risk is active",
  );
  highRiskAction.onClick();
  assert.strictEqual(highRiskAction.active?.(), false);

  // 2. Right Drawer (`risk-radar`): inline accordion expansion inside `.ks-plugin-rank-item` with in-place toggle & scroll preservation
  const rightEntry = host.rightDrawerTabs.get("risk-radar");
  assert.ok(rightEntry, "Risk radar right drawer tab must be registered");
  const rightExt = rightEntry.ext;
  let renderedDrawerHtml = "";
  let drawerInnerHtmlWriteCount = 0;
  const mockWrapEl = { scrollTop: 148 };
  const rowClickHandlers = new Map<string, (ev: { target: null }) => void>();
  const mockRankRows = [
    {
      dataset: { rankNode: "node-alpha" },
      expanded: true,
      classList: {
        toggle(_cls: string, force?: boolean) {
          if (typeof force === "boolean") {
            mockRankRows[0]!.expanded = force;
          }
        },
      },
      setAttribute() {},
      addEventListener(_ev: string, fn: (ev: { target: null }) => void) {
        rowClickHandlers.set("node-alpha", fn);
      },
    },
    {
      dataset: { rankNode: "node-beta" },
      expanded: false,
      classList: {
        toggle(_cls: string, force?: boolean) {
          if (typeof force === "boolean") {
            mockRankRows[1]!.expanded = force;
          }
        },
      },
      setAttribute() {},
      addEventListener(_ev: string, fn: (ev: { target: null }) => void) {
        rowClickHandlers.set("node-beta", fn);
      },
    },
  ];
  const mockDrawerContainer = {
    dataset: {} as Record<string, string>,
    set innerHTML(val: string) {
      renderedDrawerHtml = val;
      drawerInnerHtmlWriteCount += 1;
    },
    get innerHTML() {
      return renderedDrawerHtml;
    },
    querySelector(sel: string) {
      if (sel === ".ks-plugin-drawer-wrap" && drawerInnerHtmlWriteCount > 0) {
        return mockWrapEl;
      }
      return null;
    },
    querySelectorAll(sel: string) {
      if (sel === "[data-rank-node]") {
        return mockRankRows;
      }
      return [];
    },
  } as unknown as HTMLElement;

  rightExt.renderView!(mockDrawerContainer, snap, "zh");
  assert.strictEqual(drawerInnerHtmlWriteCount, 1);
  assert.ok(
    renderedDrawerHtml.includes('class="ks-plugin-rank-item expanded"') &&
      renderedDrawerHtml.includes("ks-plugin-rank-detail-collapse"),
    "Right drawer must expand the active risk item inline via 0fr->1fr .ks-plugin-rank-detail-collapse",
  );
  assert.ok(
    renderedDrawerHtml.includes("data-expanded-audit-for="),
    "Expanded inline detail card must render inside the clicked ranking item",
  );
  assert.strictEqual(
    renderedDrawerHtml.includes("当前选中节点深度审计"),
    false,
    "Separate top inspection card must be removed in favor of inline item expansion",
  );

  // Subsequent renderView with same risk data (e.g. triggered by selection change) must update in-place without overwriting innerHTML or resetting scrollTop
  rightExt.renderView!(mockDrawerContainer, snap, "zh");
  assert.strictEqual(
    drawerInnerHtmlWriteCount,
    1,
    "Unchanged risk data must toggle .expanded in-place without rewriting innerHTML",
  );
  assert.strictEqual(
    mockWrapEl.scrollTop,
    148,
    "Scroll position must be preserved across selection/expansion changes",
  );

  // 3. Bottom Dock (`risk-radar`): spotlight filter differentiation, decorator badge sync & no overflow audit item cards
  const dockEntry = host.bottomDockTabs.get("risk-radar");
  assert.ok(dockEntry, "Risk radar bottom dock tab must be registered");
  const dockExt = dockEntry.ext;
  let renderedDockHtml = "";
  const filterClickHandlers = new Map<string, (ev: { stopPropagation: () => void }) => void>();
  const mockDockContainer = {
    set innerHTML(val: string) {
      renderedDockHtml = val;
    },
    get innerHTML() {
      return renderedDockHtml;
    },
    querySelector() {
      return null;
    },
    querySelectorAll(selector: string) {
      if (selector === "[data-risk-dock-filter]") {
        return ["all", "stale", "falsified", "unverified", "hubs"].map((f) => ({
          dataset: { riskDockFilter: f },
          addEventListener: (_ev: string, fn: (ev: { stopPropagation: () => void }) => void) => {
            filterClickHandlers.set(f, fn);
          },
        }));
      }
      return [];
    },
  } as unknown as HTMLElement;

  dockExt.renderPanel!(mockDockContainer, snap, "zh");
  assert.ok(
    renderedDockHtml.includes("ks-risk-filter-count") &&
      renderedDockHtml.includes("risk-dock-open-drawer-btn"),
    "Bottom dock panel must render filter buttons with count badges and open-drawer action",
  );
  assert.strictEqual(
    renderedDockHtml.includes("ks-risk-dock-node-card"),
    false,
    "Bottom dock Layer 2 must not render horizontal audit item preview cards (kept exclusively in right drawer)",
  );

  // Switch to 'falsified' filter (`#node-beta` is falsified & lacks @source citation)
  filterClickHandlers.get("falsified")?.({ stopPropagation() {} });
  const falsifiedSpotlight = env.getSpotlight();
  assert.ok(falsifiedSpotlight, "Falsified filter must activate canvas spotlight");
  assert.ok(
    falsifiedSpotlight.has("node-beta"),
    "Falsified node node-beta must be in spotlight set",
  );

  const falsifiedSummary = dockExt.resolveSummary?.(snap, "zh");
  assert.ok(
    falsifiedSummary?.pillText.includes("证伪") &&
      falsifiedSummary?.summaryText === "" &&
      falsifiedSummary?.metrics?.some((m) => m.includes("匹配")),
    "Bottom dock summary pill must reflect the active Falsified filter with simplified metrics-only statistics",
  );

  const betaNode = snap.scene!.nodes.find((n) => n.node_id === "#node-beta")!;
  const decBadges = host.evaluateNodeDecorators(betaNode);
  assert.ok(
    decBadges.some((b) => b.badgeText?.startsWith("FALSIFIED ·")),
    "Canvas node decorator must show filter-specific FALSIFIED badge when falsified filter is active",
  );

  // Switch to 'unverified' filter
  filterClickHandlers.get("unverified")?.({ stopPropagation() {} });
  const unvSpotlight = env.getSpotlight();
  assert.ok(
    unvSpotlight?.has("node-beta"),
    "Unverified decision node node-beta must be in spotlight set",
  );
  const unvBadges = host.evaluateNodeDecorators(betaNode);
  assert.ok(
    unvBadges.some((b) => b.badgeText?.startsWith("NO @SRC ·")),
    "Canvas node decorator must show NO @SRC badge when unverified filter is active",
  );

  // Verify semantic icons and deterministic DiceBear Gaze entity avatars
  const { renderEntityGazeAvatarHtml, renderEntityGazeAvatarSvg } = await import(
    "./entityAvatar.ts"
  );
  const avatarA1 = renderEntityGazeAvatarSvg("Elena", 20);
  const avatarA2 = renderEntityGazeAvatarSvg("@Elena", 20);
  const avatarB = renderEntityGazeAvatarSvg("Marcus", 20);
  assert.strictEqual(
    avatarA1,
    avatarA2,
    "Same entity name (with or without leading @) must produce byte-identical Gaze SVG",
  );
  assert.notStrictEqual(
    avatarA1,
    avatarB,
    "Different entity names must produce distinct Gaze SVG avatars",
  );
  assert.ok(
    renderEntityGazeAvatarHtml("Elena", 20).includes('data-avatar-style="dicebear-gaze"'),
    "Entity avatar HTML wrapper must carry data-avatar-style=dicebear-gaze",
  );
});







