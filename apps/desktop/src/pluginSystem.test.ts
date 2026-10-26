import assert from "node:assert/strict";
import test from "node:test";
import {
  type PluginHostEnvironment,
  KeystonePluginHost,
  createBuiltinCorePlugins,
  createDemoUrlCausalHeatmapPlugin,
  createRiskRadarExtensionPlugin,
  defineKeystonePlugin,
  escapePluginHtml,
  evaluateSceneNodeDegrees,
  evaluateSceneRiskAssessments,
} from "./pluginSystem.ts";
import {
  scanKeystoneLineTokens,
  setDynamicEditorTokenRules,
} from "./codemirrorKeystonePlugin.ts";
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

test("KeystonePluginHost registers core and official plugins with slot mapping", async () => {
  const snap = createMockSnapshot();
  const env = createMockEnvironment(snap);
  const host = new KeystonePluginHost(env);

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

test("KeystonePluginHost enforces security gating on third-party URL plugins", async () => {
  const snap = createMockSnapshot();
  const env = createMockEnvironment(snap);
  const host = new KeystonePluginHost(env);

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
  const host = new KeystonePluginHost(env);
  await host.setThirdPartyEnabled(true);

  const evidenceRec = await host.loadPluginFromUrl("keystone://plugins/evidence-matrix.js");
  assert.strictEqual(
    evidenceRec.definition.manifest.id,
    "thirdparty.evidence-matrix",
    "keystone://plugins/evidence-matrix.js must load thirdparty.evidence-matrix, not causal-heatmap",
  );
  assert.ok(
    host.sidebarTabs.has("evidence-matrix"),
    "Evidence Matrix sidebar tab must be registered",
  );

  const heatmapRec = await host.loadPluginFromUrl("keystone://plugins/causal-heatmap.js");
  assert.strictEqual(
    heatmapRec.definition.manifest.id,
    "thirdparty.causal-heatmap",
    "keystone://plugins/causal-heatmap.js must load thirdparty.causal-heatmap",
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
  const host = new KeystonePluginHost(env);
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
  const host = new KeystonePluginHost(env);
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
    defineKeystonePlugin({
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
  const host = new KeystonePluginHost(env);

  let pluginATeardownCalls = 0;

  await host.registerPlugin(
    defineKeystonePlugin({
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
    defineKeystonePlugin({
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
  const host = new KeystonePluginHost(env);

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
  const host = new KeystonePluginHost(env);
  await host.setThirdPartyEnabled(true);

  await host.registerPlugin(createDemoUrlCausalHeatmapPlugin("keystone://plugins/causal-heatmap.js"), {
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

test("EditorTokenRuleExtension colorHex propagates into scanKeystoneLineTokens and Risk Radar @risk(...) token", async () => {
  const snap = createMockSnapshot();
  const env = createMockEnvironment(snap);
  const host = new KeystonePluginHost(env);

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

  const tokens = scanKeystoneLineTokens("- [decision] #node-beta @risk(critical) Revert pricing", 0);
  const customTok = tokens.find((t) => t.label === "RISK · CRITICAL");
  assert.ok(customTok, "Must match @risk(critical) custom plugin token");
  assert.strictEqual(customTok?.colorHex, "#F59E0B", "Custom token must carry colorHex from plugin rule");

  setDynamicEditorTokenRules([]);
});

test("Bridge events (onNodeHover, onTerritoryClick, onCameraDimensionChange, onTemporalChange) and reloadPlugin error capture", async () => {
  const snap = createMockSnapshot();
  const env = createMockEnvironment(snap);
  const host = new KeystonePluginHost(env);

  const receivedEvents: string[] = [];
  let shouldThrowOnReload = false;

  await host.registerPlugin(
    defineKeystonePlugin({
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

