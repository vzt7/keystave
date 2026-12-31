import assert from "node:assert/strict";
import test from "node:test";
import {
  type PluginContext,
  type PluginHostEnvironment,
  type PluginSlotKind,
  type SemanticSeedsHostRequest,
  KeystavePluginHost,
  SEMANTIC_RECALL_PLUGIN_ID,
  clearRiskAssessmentMemoCache,
  computeSnapshotCacheSignature,
  computeSnapshotStructuralHash,
  createRiskRadarExtensionPlugin,
  createSemanticRecallExtensionPlugin,
  defineKeystavePlugin,
  escapePluginHtml,
  evaluateSceneNodeDegrees,
  evaluateSceneRiskAssessments,
  formatPluginAgentMarkdownToHtml,
  getOrBuildVaultGraphIndex,
  normalizeSemanticRecallSettings,
  sanitizePluginHtmlFragment,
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
import {
  createTauriPluginPersistenceBackend,
  isActiveDocumentPluginWritable,
  syncPluginAgentToolsToPiRuntime,
} from "./workbench/pluginHostBootstrap.ts";
import { wb } from "./workbench/core/state.ts";
import {
  CANVAS_VIEW_STORAGE_KEY,
  activateCanvasView,
  handleCanvasViewUnregistered,
  resetCanvasViewHostForTest,
  restoreCanvasViewForProject,
  syncCanvasViewRuntimeMode,
  syncCanvasViewsWithHost,
} from "./workbench/canvasView/viewHost.ts";
import { revealOnCanvas } from "./workbench/canvasView/reveal.ts";
import { toastManager } from "./lib/toast.ts";
import type { NodeSpatialLayout, WorkbenchSnapshot } from "./types.ts";
import {
  RISK_RADAR_SERVICE_ID,
  type NodeRiskAssessment,
  type RiskRadarService,
  buildRiskAuditAgentPrompt,
  matchesRiskAuditQuery,
  resolveRiskRadarNodeDecoration,
} from "./plugins/riskRadarPlugin.ts";
import { hexToOklab } from "./workbench/canvas/theme/themeColor.ts";

function createMockSnapshot(): WorkbenchSnapshot {
  const nodeA: NodeSpatialLayout = {
    node_id: "#node-alpha",
    branch_id: "main",
    case_id: "case-alpha",
    track: "market",
    tier: "case",
    rank: 1,
    kind: "event",
    class: "evidence",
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
    tier: "case",
    rank: 4,
    kind: "decision",
    class: "decision",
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
    active_theme_id: "cosmos",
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
      themeId: "cosmos",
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
    openAgentWithPrompt: () => {},
    showToast: () => {},
    activateSidebarTab: () => {},
    activateBottomDockTab: () => {},
    activateRightDrawerTab: () => {},
  };
}

test("KeystavePluginHost registers bundled plugins with slot mapping", async () => {
  const snap = createMockSnapshot();
  const env = createMockEnvironment(snap);
  const host = new KeystavePluginHost(env);

  await host.registerPlugin(createRiskRadarExtensionPlugin(), { forceEnable: true });

  const riskRadar = host.getPlugin("ext.risk-radar");
  assert.ok(riskRadar, "Risk Radar extension must be present");
  assert.strictEqual(riskRadar?.enabled, true, "Risk Radar should be enabled by default");
  assert.strictEqual(riskRadar?.trustTier, "official");
  assert.deepStrictEqual(
    host.getInstalledPlugins().map((r) => r.definition.manifest.id),
    ["ext.risk-radar"],
    "Core HUD tabs are static DOM, not shell plugins",
  );

  // Check slot registrations
  assert.strictEqual(
    host.slots.map("sidebar.tab").has("risk-radar"),
    false,
    "Risk Radar must no longer register a duplicate sidebar tab",
  );
  assert.ok(host.slots.map("rightDrawer.tab").has("risk-radar"), "Risk Radar right drawer tab registered");
  assert.ok(host.slots.map("bottomDock.tab").has("risk-radar"), "Risk Radar bottom dock tab registered");
  assert.ok(host.slots.map("agent.slashCommand").has("/risk"), "Risk slash command registered");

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

test("Built-in plugins stay enabled and no plugin may claim a core HUD tab id", async () => {
  const snap = createMockSnapshot();
  const env = createMockEnvironment(snap);
  const host = new KeystavePluginHost(env);

  host.registerBuiltinPlugins([
    defineKeystavePlugin({
      manifest: {
        id: "core.always-on",
        name: "Always On",
        version: "1.0.0",
        description: "Builtin tier",
        trustTier: "builtin",
        slots: ["command"],
      },
      activate(ctx) {
        ctx.registerCommand({ id: "core.always-on.ping", title: "Ping", run: () => {} });
      },
    }),
  ]);
  assert.strictEqual(host.getPlugin("core.always-on")?.state, "active");
  assert.strictEqual(await host.setPluginEnabled("core.always-on", false), false);
  assert.strictEqual(host.getPlugin("core.always-on")?.active, true, "Builtin plugins cannot be disabled");

  for (const [slot, id] of [
    ["sidebar.tab", "docs"],
    ["bottomDock.tab", "timeline"],
    ["rightDrawer.tab", "agent"],
  ] as const) {
    const rec = await host.registerPlugin(
      defineKeystavePlugin({
        manifest: {
          id: `ext.hijack-${id}`,
          name: "Hijack",
          version: "1.0.0",
          description: "Tries to reuse a core tab id",
          slots: [slot],
        },
        activate(ctx) {
          const tab = { id, title: "X", icon: "folder" };
          if (slot === "sidebar.tab") ctx.registerSidebarTab(tab);
          else if (slot === "bottomDock.tab") ctx.registerBottomDockTab(tab);
          else ctx.registerRightDrawerTab(tab);
        },
      }),
    );
    assert.strictEqual(rec.state, "error");
    assert.ok(rec.error?.includes("[Protected Slot ID]"), rec.error ?? "");
  }
});

test("Risk scores reuse the graph across file opens and expand exact downstream chains on demand", () => {
  const snap = createMockSnapshot();
  snap.revisions = { scene: 17, files: 1, mutations: 1, config: 1, tray: 1 };
  snap.active_project_root = "/one";
  const scene = snap.scene!;
  let source = "node-beta";
  for (let i = 0; i < 8; i++) {
    const target = "extra-" + i;
    scene.nodes.push({ ...scene.nodes[0]!, node_id: target });
    scene.edges.push({ ...scene.edges[0]!, source_id: source, target_id: target });
    source = target;
  }
  const graph = getOrBuildVaultGraphIndex(snap);
  const risk = evaluateSceneRiskAssessments(snap, "zh");
  const entry = risk.get("node-alpha")!;
  assert.ok(!graph.downstreamIdsByNode.has("node-alpha"), "the capped score is not a full closure");
  assert.equal(entry.isHub, true);
  assert.equal(entry.downstreamIds.length, 9);
  assert.equal(entry.downstreamIds.at(-1), "extra-7");
  const reasons = entry.reasons;
  assert.equal(entry.reasons, reasons);
  assert.equal(reasons.filter(reason => reason.includes("下游 9")).length, 1);
  const next = { ...snap, active_file_path: "cases/other.md", revisions: { ...snap.revisions, files: 2 } };
  assert.notEqual(evaluateSceneRiskAssessments(next, "en"), risk);
  assert.equal(evaluateSceneRiskAssessments(next, "zh"), risk);
  assert.notEqual(evaluateSceneRiskAssessments({ ...next, active_project_root: "/two" }, "zh"), risk);
  const original = evaluateSceneRiskAssessments(next, "zh");
  next.revisions.scene++;
  assert.notEqual(evaluateSceneRiskAssessments(next, "zh"), original);
  assert.equal(evaluateSceneRiskAssessments(next, "zh", { hubMinDownstream: 10 }).get("node-alpha")!.isHub, false);
  clearRiskAssessmentMemoCache();
});

test("Snapshot-level memoization caches risk assessments, node degrees, decorators, and card chips", async () => {
  const snap = createMockSnapshot();
  const env = createMockEnvironment(snap);
  const host = new KeystavePluginHost(env);
  await host.registerPlugin(createRiskRadarExtensionPlugin(), {
    forceEnable: true,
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

  // 4. A render-pass resolver reads the snapshot (and hashes its signature) once, not once per node
  let snapshotReads = 0;
  const countingEnv: PluginHostEnvironment = {
    ...env,
    getSnapshot: () => {
      snapshotReads++;
      return env.getSnapshot();
    },
  };
  const passHost = new KeystavePluginHost(countingEnv);
  await passHost.registerPlugin(createRiskRadarExtensionPlugin(), { forceEnable: true });
  snapshotReads = 0;
  const resolveDecorators = passHost.createNodeDecoratorResolver();
  const passResults = snap.scene!.nodes.map((n) => resolveDecorators(n));
  assert.strictEqual(snapshotReads, 1, "One resolver pass must read the snapshot exactly once");
  snap.scene!.nodes.forEach((n, i) => {
    assert.deepStrictEqual(passResults[i], passHost.evaluateNodeDecorators(n));
  });
  // The next pass still sees in-place snapshot edits
  nodeB.status = "stale";
  const nextPassDecorators = passHost.createNodeDecoratorResolver()(nodeB);
  assert.notStrictEqual(nextPassDecorators, passResults[1], "A new pass must revalidate the snapshot signature");
});

test("All 4 extension slots (doc.headerAction, sidebar.headerAction, agent.tool, canvas.layout) evaluate end-to-end", async () => {
  const snap = createMockSnapshot();
  const env = createMockEnvironment(snap);
  const host = new KeystavePluginHost(env);
  await host.registerPlugin(createRiskRadarExtensionPlugin(), {
    forceEnable: true,
  });

  // 1. doc.headerAction & sidebar.headerAction
  assert.ok(
    host.slots.map("editor.headerAction").has("ext.risk-radar.doc-action"),
    "Risk Radar must register doc.headerAction",
  );
  assert.ok(
    !host.slots.map("sidebar.headerAction").has("ext.risk-radar.sidebar-action"),
    "Risk Radar must not clutter docs header with a redundant风险扫描 button",
  );

  // 3. agent.tool
  assert.ok(host.slots.map("agent.tool").has("audit_causal_risk"), "Risk Radar must register audit_causal_risk agent tool");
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
  });

  assert.ok(
    host.slots.map("command").has("ext.risk-radar.toggle-spotlight"),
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

test("canvas.overlay slot and legacy overlay registration methods are retired", async () => {
  const snap = createMockSnapshot();
  const env = createMockEnvironment(snap);
  const host = new KeystavePluginHost(env);

  assert.strictEqual("hasCanvasOverlays" in host, false, "host must not expose hasCanvasOverlays");
  assert.strictEqual("drawCanvasOverlays" in host, false, "host must not expose drawCanvasOverlays");

  const rec = await host.registerPlugin(
    defineKeystavePlugin({
      manifest: {
        id: "ext.retired-overlay",
        name: "Retired Overlay",
        version: "1.0.0",
        description: "Verifies retired canvas.overlay slot is rejected",
        slots: ["canvas.overlay" as unknown as PluginSlotKind],
      },
      activate() {},
    }),
    { forceEnable: true },
  );
  assert.strictEqual(rec.state, "error");
  assert.match(rec.error ?? "", /\[Unknown Slot\]/);

  let ctxHadLegacyMethod = true;
  await host.registerPlugin(
    defineKeystavePlugin({
      manifest: {
        id: "ext.check-context-surface",
        name: "Context Surface Check",
        version: "1.0.0",
        description: "Verifies registerCanvasOverlay is removed from PluginContext",
        slots: [],
      },
      activate(ctx) {
        ctxHadLegacyMethod = "registerCanvasOverlay" in ctx;
      },
    }),
    { forceEnable: true },
  );
  assert.strictEqual(ctxHadLegacyMethod, false);
});

test("EditorTokenRuleExtension colorHex propagates into scanKeystaveLineTokens and Risk Radar @risk(...) token", async () => {
  const snap = createMockSnapshot();
  const env = createMockEnvironment(snap);
  const host = new KeystavePluginHost(env);

  await host.registerPlugin(createRiskRadarExtensionPlugin(), {
    forceEnable: true,
  });

  const rules = Array.from(host.slots.map("editor.tokenRule").values());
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
  const customTok = tokens.find((t) => t.label === "RISK CRITICAL");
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

  // 3. Disabling the plugin while its layout is active must fall back to 'dag_layered'
  await host.setPluginEnabled("ext.round3-canvas-test", false);
  const nextAfterFallback = cycleSpatialLayoutAlgorithm();
  assert.strictEqual(
    nextAfterFallback,
    "chronological",
    "After disabling the active custom layout plugin, layout must fall back to dag_layered (so cycling next yields chronological)",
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
      kind: "note",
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
  ribbon.id = "ks-ribbon";
  const sidebar = new MockElement("aside");
  sidebar.id = "ks-sidebar";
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
  });

  assert.strictEqual(
    host.slots.map("canvas.toolbar").get("ext.risk-radar.toolbar"),
    undefined,
    "Risk Radar must not register a canvas toolbar button (the dock tab and command cover it)",
  );

  // Toggle the Risk Radar spotlight on through its command
  host.executeCommand("ext.risk-radar.toggle-spotlight");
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

  // Risk Radar must recognize it no longer owns the spotlight: toggling turns it back on
  // instead of clearing the other plugin's spotlight
  host.executeCommand("ext.risk-radar.toggle-spotlight");
  assert.strictEqual(
    host.getSpotlightOwnerPluginId(),
    "ext.risk-radar",
    "Risk Radar toggle must re-activate when another plugin stole spotlight ownership",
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
  host.registerBuiltinPlugins([createRiskRadarExtensionPlugin()]);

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
  host.registerBuiltinPlugins([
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
  ]);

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

    // 2. Switch to plugin.helix and verify getLayoutDisplayLabel returns localized plugin layout label
    setSpatialLayoutAlgorithm("plugin.helix", false);
    applyLanguage("zh");
    assert.strictEqual(injectedOpt?.textContent, "螺旋布局");
    assert.strictEqual(
      getLayoutDisplayLabel("plugin.helix"),
      "螺旋布局",
      "getLayoutDisplayLabel must return localized plugin layout label in Chinese",
    );

    applyLanguage("en");
    assert.strictEqual(injectedOpt?.textContent, "Helix Layout");
    assert.strictEqual(
      getLayoutDisplayLabel("plugin.helix"),
      "Helix Layout",
      "getLayoutDisplayLabel must return localized plugin layout label in English",
    );

    // 3. Default `/` menu shows first-class plugin slashCommands (e.g. `/risk`) and hides `/tool` & `/cmd` until prefixed
    const defaultSlashItems = buildSlashPopoverItems("");
    assert.ok(
      defaultSlashItems.some((item) => item.label === "/risk"),
      "buildSlashPopoverItems(\"\") must keep first-class plugin agent.slashCommand entries",
    );
    assert.ok(
      !defaultSlashItems.some((item) => item.label.startsWith("/tool ") || item.label.startsWith("/cmd ")),
      "buildSlashPopoverItems(\"\") must hide verbose /tool and /cmd entries by default",
    );

    const toolSlashItems = buildSlashPopoverItems("tool helix");
    assert.ok(
      toolSlashItems.some((item) => item.label === "/tool helix_Cluster_Audit" && item.desc.includes("Helix causal cluster")),
      "buildSlashPopoverItems(\"tool ...\") must expand plugin agent.tool entries",
    );

    const cmdSlashItems = buildSlashPopoverItems("cmd");
    assert.ok(
      cmdSlashItems.some((item) => item.label.startsWith("/cmd ")),
      "buildSlashPopoverItems(\"cmd\") must expand plugin command entries",
    );

    await host.setPluginEnabled("ext.round4-suite", false);
    assert.strictEqual(
      settingsLayoutSelect.querySelector('option[data-plugin-slot="true"][value="plugin.helix"]'),
      null,
      "Disabling the plugin must remove its <option> from #settings-layout-select",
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

  // 1. Third-party plugin attempting to register an undeclared slot (`agent.tool` when only `sidebar.tab` is declared)
  const undeclaredRec = await host.registerPlugin(
    defineKeystavePlugin({
      manifest: {
        id: "thirdparty.undeclared-slot",
        name: "Undeclared Slot",
        version: "1.0.0",
        description: "Tries to register agent.tool without declaring it",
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
    { forceEnable: true },
  );
  assert.strictEqual(undeclaredRec.active, false);
  assert.ok(
    undeclaredRec.error?.includes("[Undeclared Slot]"),
    "Third-party plugin registering an undeclared slot must fail with [Undeclared Slot]",
  );
  assert.strictEqual(host.slots.map("agent.tool").has("sneaky_tool"), false);

  // 2. Third-party plugin attempting to overwrite a protected core slot ID (`docs`)
  const hijackCoreRec = await host.registerPlugin(
    defineKeystavePlugin({
      manifest: {
        id: "thirdparty.hijack-core",
        name: "Hijack Core",
        version: "1.0.0",
        description: "Tries to overwrite builtin 'docs' sidebar tab",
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
    { forceEnable: true },
  );
  assert.strictEqual(hijackCoreRec.active, false);
  assert.ok(
    hijackCoreRec.error?.includes("[Protected Slot ID]"),
    "Plugin attempting to overwrite protected static slot 'docs' must fail with [Protected Slot ID]",
  );
  assert.strictEqual(
    host.slots.map("sidebar.tab").has("docs"),
    false,
    "Core 'docs' tab stays static DOM and never enters the plugin registry",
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
  assert.strictEqual(host.slots.map("sidebar.tab").get("custom-tab-1")?.pluginId, "ext.owner-a");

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
    host.slots.map("sidebar.tab").get("custom-tab-1")?.pluginId,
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
    await host.registerPlugin(createRiskRadarExtensionPlugin(), { forceEnable: true });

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
              const hasLegacyVaultMethod = "getRiskAssessment" in (ctx.vault as unknown as Record<string, unknown>);
              const risk = ctx.getService<RiskRadarService>(RISK_RADAR_SERVICE_ID)?.getRiskAssessment("node-beta");
              const depth = ctx.settings.get<number>("maxDepth");
              vaultQuerySummary = `${alpha?.node_id}|down:${downstream.join(",")}|up:${upstreamOfGamma.join(",")}|stale:${staleNodes.length}|legacy:${hasLegacyVaultMethod}|risk:${risk?.level}|depth:${depth}`;
            },
          });
        },
      }),
    );

    host.executeCommand("ext.vault-and-settings.inspect");
    assert.strictEqual(
      vaultQuerySummary,
      "#node-alpha|down:node-beta,node-gamma|up:node-beta|stale:1|legacy:false|risk:critical|depth:3",
      "VaultBridge must resolve node/upstream/downstream without hardcoded risk coupling; risk comes from RISK_RADAR_SERVICE_ID",
    );

    // Update setting with value above max (99 -> clamped to 10)
    const clamped = host.setPluginSetting("ext.vault-and-settings", "maxDepth", 99);
    assert.strictEqual(clamped, 10, "setPluginSetting must clamp numeric setting to schema max=10");
    assert.strictEqual(observedSettingChange, "maxDepth=10");

    // Plugin settings persist under the plugin-scoped localStorage prefix
    assert.ok(
      Array.from(memStore.keys()).some((k) => k.startsWith("keystave_plugin_kv::ext.vault-and-settings::")),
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
      host.slots.map("canvas.decorator").has("ext.faulty-decorator.hook"),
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

test("Round 6.2: activationTimeoutMs guard and O(1) VaultGraphIndex extended filters", async () => {
  const snap = createMockSnapshot();
  const env = createMockEnvironment(snap);
  const host = new KeystavePluginHost(env);

  // 1. ctx.vault extended filters (layer, hasSources, getNodeDegree)
  const vaultRec = await host.registerPlugin(
    defineKeystavePlugin({
      manifest: {
        id: "ext.vault-filters",
        name: "Vault Filters",
        version: "1.0.0",
        description: "Queries VaultGraphIndex",
        slots: ["command"],
      },
      activate(ctx) {
        const grounded = ctx.vault.getNodes({ class: "evidence", hasSources: true });
        const byClassPrefix = ctx.vault.searchNodes("class:decision");
        const byKindPrefix = ctx.vault.searchNodes("kind:event churn");
        const degA = ctx.vault.getNodeDegree("#node-alpha");
        ctx.registerCommand({
          id: "ext.vault-filters.check",
          title: escapePluginHtml(
            "Check:" + grounded.length + ":" + degA.total + ":" + byClassPrefix.length + ":" + byKindPrefix.length,
          ),
          run: () => {},
        });
      },
    }),
  );
  assert.strictEqual(vaultRec.state, "active");
  assert.strictEqual(
    host.slots.map("command").get("ext.vault-filters.check")?.ext.title,
    "Check:1:1:1:1",
    "Plugins must query VaultGraphIndex extended filters (class, class:/kind: search prefixes, hasSources, getNodeDegree)",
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
    tier: "case",
    rank: 5,
    kind: "outcome",
    class: "outcome",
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

  let capturedZombieCtx: any = null;

  const zombieRec = await host.registerPlugin(
    defineKeystavePlugin({
      manifest: {
        id: "thirdparty.zombie-async",
        name: "Zombie Async Plugin",
        version: "1.0.0",
        description: "Captures ctx and attempts mutations after timeout disposal",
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
    host.slots.map("command").has("thirdparty.zombie.late-cmd"),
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
  assert.strictEqual(host.slots.map("command").get("ext.topo-consumer.ping")?.ext.title, "TOPO_READY");

  // 2. Disable Provider -> Consumer transitions to 'standby' (enabled=true, active=false)
  await host.setPluginEnabled("ext.topo-provider", false);
  assert.strictEqual(host.getPlugin("ext.topo-provider")?.state, "disabled");
  assert.strictEqual(host.getPlugin("ext.topo-consumer")?.enabled, true);
  assert.strictEqual(host.getPlugin("ext.topo-consumer")?.active, false);
  assert.strictEqual(host.getPlugin("ext.topo-consumer")?.state, "standby");
  assert.strictEqual(host.slots.map("command").has("ext.topo-consumer.ping"), false);

  // 3. Re-enable Provider -> Consumer must automatically cascade-reactivate from 'standby' to 'active'!
  await host.setPluginEnabled("ext.topo-provider", true);
  assert.strictEqual(host.getPlugin("ext.topo-provider")?.state, "active");
  assert.strictEqual(
    host.getPlugin("ext.topo-consumer")?.active,
    true,
    "Re-enabling a dependency provider must automatically cascade-reactivate enabled standby dependents",
  );
  assert.strictEqual(host.getPlugin("ext.topo-consumer")?.state, "active");
  assert.strictEqual(host.slots.map("command").get("ext.topo-consumer.ping")?.ext.title, "TOPO_READY");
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
    assert.strictEqual(host.slots.map("agent.slashCommand").has("/crash"), false);
  } finally {
    (globalThis as Record<string, unknown>).localStorage = prevStorage;
  }
});

test("Round 8: non-blocking hung deactivate, circuit-breaker dependent cascade & legacy registry cleanup", async () => {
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
    host.registerBuiltinPlugins([createRiskRadarExtensionPlugin()]);

    // 1. A hung async `deactivate()` must not block disabling the plugin
    await host.registerPlugin(
      defineKeystavePlugin({
        manifest: {
          id: "ext.hung-deactivate",
          name: "Hung Deactivate Plugin",
          version: "1.0.0",
          description: "Hangs in deactivate",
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
      { forceEnable: true },
    );

    assert.strictEqual(host.getPlugin("ext.hung-deactivate")?.active, true);
    const disabled = await host.setPluginEnabled("ext.hung-deactivate", false);
    assert.strictEqual(disabled, true, "Hung deactivate() must not deadlock setPluginEnabled");
    assert.strictEqual(host.getPlugin("ext.hung-deactivate")?.state, "disabled");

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
    assert.strictEqual(host.slots.map("command").has("ext.cb-consumer.ping"), false);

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
    assert.strictEqual(host.slots.map("command").has("ext.cb-consumer.ping"), true);

    // 3. Registries persisted by the retired third-party loader keep their enabled flags,
    //    and the next save drops the remote URLs and cached plugin source code.
    mockStore.set(
      "keystave_plugin_registry_v1",
      JSON.stringify({
        thirdPartyEnabled: true,
        enabledMap: { "ext.risk-radar": false, "thirdparty.legacy": true },
        installedThirdPartyUrls: [
          {
            id: "thirdparty.legacy",
            url: "https://example.com/legacy.js",
            cachedSource: "module.exports = {}",
          },
        ],
      }),
    );
    const restoredHost = new KeystavePluginHost(env);
    restoredHost.registerBuiltinPlugins([createRiskRadarExtensionPlugin()]);
    assert.strictEqual(restoredHost.getPlugin("ext.risk-radar")?.state, "disabled");
    assert.strictEqual(restoredHost.getPlugin("thirdparty.legacy"), undefined);
    const persisted = JSON.parse(mockStore.get("keystave_plugin_registry_v1") ?? "{}");
    assert.deepStrictEqual(Object.keys(persisted), ["enabledMap"]);
    assert.strictEqual(persisted.enabledMap["ext.risk-radar"], false);
  } finally {
    (globalThis as Record<string, unknown>).localStorage = prevStorage;
  }
});

test("Risk Radar UX: consolidated right-drawer search, hover pre-highlight, inline accordion expansion, and bottom-dock spotlight", async () => {
  const snap = createMockSnapshot();
  snap.scene!.nodes.push({
    ...snap.scene!.nodes[0],
    node_id: "#node-gamma",
    content: "Unverified decision node without source",
    status: "active",
    kind: "decision",
    class: "decision",
    rank: 4,
    sources: [],
  });
  const pulsedCalls: Array<{ ids: string[]; colorHex?: string }> = [];
  const baseEnv = createMockEnvironment(snap);
  const env: PluginHostEnvironment = {
    ...baseEnv,
    pulseNodes: (ids, colorHex) => {
      pulsedCalls.push({ ids, colorHex });
    },
  };
  const host = new KeystavePluginHost(env);
  await host.registerPlugin(createRiskRadarExtensionPlugin(), {
    forceEnable: true,
  });

  // 1. Left Sidebar (`risk-radar`) is consolidated out of sidebar.tab
  assert.strictEqual(
    host.slots.map("sidebar.tab").has("risk-radar"),
    false,
    "Risk Radar must not register a duplicate sidebar.tab",
  );

  // Verify pure matchesRiskAuditQuery helper
  const riskSvc = host.slots.getService<RiskRadarService>(RISK_RADAR_SERVICE_ID)!;
  const gammaAssessment = riskSvc.getRiskAssessment("node-gamma")!;
  assert.ok(matchesRiskAuditQuery(gammaAssessment, ""));
  assert.ok(matchesRiskAuditQuery(gammaAssessment, "#node-gamma"));
  assert.ok(matchesRiskAuditQuery(gammaAssessment, "unverified"));
  assert.ok(matchesRiskAuditQuery(gammaAssessment, "case-alpha"));
  assert.ok(matchesRiskAuditQuery(gammaAssessment, `RISK ${gammaAssessment.riskScore}`));
  assert.strictEqual(matchesRiskAuditQuery(gammaAssessment, "non-existent-keyword"), false);

  // 2. Right Drawer (`risk-radar`): search input, in-place list filtering, hover pulse, inline accordion expansion & scroll preservation
  const rightEntry = host.slots.map("rightDrawer.tab").get("risk-radar");
  assert.ok(rightEntry, "Risk radar right drawer tab must be registered");
  const rightExt = rightEntry.ext;
  let renderedDrawerHtml = "";
  let renderedListHtml = "";
  let drawerInnerHtmlWriteCount = 0;
  const mockWrapEl = { scrollTop: 148 };
  const rowClickHandlers = new Map<string, (ev: { target: null }) => void>();
  const rowHoverHandlers = new Map<string, () => void>();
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
      addEventListener(ev: string, fn: (arg?: unknown) => void) {
        if (ev === "click") rowClickHandlers.set("node-alpha", fn as (ev: { target: null }) => void);
        if (ev === "mouseenter") rowHoverHandlers.set("node-alpha", fn as () => void);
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
      addEventListener(ev: string, fn: (arg?: unknown) => void) {
        if (ev === "click") rowClickHandlers.set("node-beta", fn as (ev: { target: null }) => void);
        if (ev === "mouseenter") rowHoverHandlers.set("node-beta", fn as () => void);
      },
    },
  ];
  const mockCountEl = { textContent: "3" };
  let searchFocused = false;
  const searchHandlers: {
    input?: () => void;
    keydown?: (ev: { key: string; preventDefault: () => void; stopPropagation: () => void }) => void;
    clear?: (ev: { stopPropagation: () => void }) => void;
  } = {};
  const mockSearchInput = {
    value: "",
    focus() {
      searchFocused = true;
    },
    addEventListener(ev: string, fn: (...args: any[]) => void) {
      if (ev === "input") searchHandlers.input = fn as () => void;
      if (ev === "keydown") {
        searchHandlers.keydown = fn as (ev: {
          key: string;
          preventDefault: () => void;
          stopPropagation: () => void;
        }) => void;
      }
    },
  };
  const mockClearBtn = {
    hidden: true,
    addEventListener(ev: string, fn: (ev: { stopPropagation: () => void }) => void) {
      if (ev === "click") searchHandlers.clear = fn;
    },
  };
  const downstreamHoverHandlers = new Map<string, () => void>();
  const mockDownstreamBtns = [
    {
      dataset: { auditDownstreamJump: "node-beta" },
      addEventListener(ev: string, fn: () => void) {
        if (ev === "mouseenter") downstreamHoverHandlers.set("node-beta", fn);
      },
    },
  ];
  const mockRankingListEl = {
    set innerHTML(val: string) {
      renderedListHtml = val;
    },
    get innerHTML() {
      return renderedListHtml;
    },
    querySelectorAll(sel: string) {
      if (sel === "[data-rank-node]") {
        return mockRankRows;
      }
      if (sel === "[data-audit-downstream-jump]") {
        return mockDownstreamBtns;
      }
      return [];
    },
  };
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
      if (sel === "[data-audit-ranking-list]" && drawerInnerHtmlWriteCount > 0) {
        return mockRankingListEl;
      }
      if (sel === "[data-audit-section-count]" && drawerInnerHtmlWriteCount > 0) {
        return mockCountEl;
      }
      if (sel === "[data-audit-search]" && drawerInnerHtmlWriteCount > 0) {
        return mockSearchInput;
      }
      if (sel === "[data-audit-search-clear]" && drawerInnerHtmlWriteCount > 0) {
        return mockClearBtn;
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
    renderedDrawerHtml.includes('data-audit-search') &&
      renderedDrawerHtml.includes('data-audit-search-clear'),
    "Right drawer must render search input and clear button",
  );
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
  assert.ok(
    renderedDrawerHtml.includes('data-audit-downstream-jump="node-beta"') &&
      renderedDrawerHtml.includes('data-ref-node="node-beta"') &&
      renderedDrawerHtml.includes('data-ks-tooltip="') &&
      renderedDrawerHtml.includes('data-ks-tooltip-mode="always"'),
    "Downstream chips must expose data-ref-node and data-ks-tooltip attributes for HUD hover cards",
  );

  // Hover pre-highlight on a ranking row pulses the node and its downstream blast radius
  rowHoverHandlers.get("node-alpha")?.();
  assert.ok(
    pulsedCalls.some(
      (call) => call.ids.includes("node-alpha") && call.ids.includes("node-beta"),
    ),
    "Hovering a Risk Audit item must pulse the node and its downstream dependencies on canvas",
  );

  // Hovering a downstream chip pulses that specific downstream node with its status color
  pulsedCalls.length = 0;
  downstreamHoverHandlers.get("node-beta")?.();
  assert.deepStrictEqual(
    pulsedCalls,
    [{ ids: ["node-beta"], colorHex: "#F43F5E" }],
    "Hovering a falsified downstream chip must pulse node-beta in #F43F5E",
  );

  // Typing in search input filters ranking list in-place without rewriting outer container innerHTML
  assert.ok(searchHandlers.input && searchHandlers.keydown && searchHandlers.clear);
  mockSearchInput.value = "gamma";
  searchHandlers.input();
  assert.strictEqual(
    drawerInnerHtmlWriteCount,
    1,
    "Search input must update ranking list in-place without rewriting container innerHTML",
  );
  assert.strictEqual(mockCountEl.textContent, "1");
  assert.strictEqual(mockClearBtn.hidden, false);
  assert.ok(renderedListHtml.includes("#node-gamma"));
  assert.strictEqual(renderedListHtml.includes("#node-beta"), false);

  // Pressing Escape clears non-empty search query in-place and stops propagation
  let escPrevented = false;
  let escStopped = false;
  searchHandlers.keydown({
    key: "Escape",
    preventDefault: () => {
      escPrevented = true;
    },
    stopPropagation: () => {
      escStopped = true;
    },
  });
  assert.strictEqual(escPrevented, true);
  assert.strictEqual(escStopped, true);
  assert.strictEqual(mockSearchInput.value, "");
  assert.strictEqual(mockClearBtn.hidden, true);
  assert.ok(renderedListHtml.includes("#node-beta") && renderedListHtml.includes("#node-gamma"));

  // Clear button resets query, restores list in-place, and refocuses search input
  mockSearchInput.value = "beta";
  searchHandlers.input();
  assert.strictEqual(mockCountEl.textContent, "1");
  let clearStopped = false;
  searchHandlers.clear({
    stopPropagation: () => {
      clearStopped = true;
    },
  });
  assert.strictEqual(clearStopped, true);
  assert.strictEqual(mockSearchInput.value, "");
  assert.strictEqual(searchFocused, true);
  assert.strictEqual(mockClearBtn.hidden, true);
  assert.strictEqual(drawerInnerHtmlWriteCount, 1);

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
  const dockEntry = host.slots.map("bottomDock.tab").get("risk-radar");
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
    renderedDockHtml.includes("ks-plugin-status-dot"),
    false,
    "Risk Radar filter tabs must fold status color into the icon instead of rendering standalone dots",
  );
  assert.ok(
    renderedDockHtml.includes('class="ks-icon"') && renderedDockHtml.includes('data-tone="falsified"'),
    "Risk Radar filter tabs must retain semantic tone metadata for icon coloring",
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
    decBadges.some((b) => b.badgeText?.startsWith("FALSIFIED ")),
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
    unvBadges.some((b) => b.badgeText?.startsWith("NO @SRC ")),
    "Canvas node decorator must show NO @SRC badge when unverified filter is active",
  );

  // Verify semantic icons, strict-XML DiceBear entity avatars, and built-in catalog validation
  const {
    ENTITY_AVATAR_PRESET_SEEDS,
    ENTITY_AVATAR_STYLES,
    normalizeEntityAvatarSelection,
    renderEntityAvatarDataUri,
    renderEntityGazeAvatarHtml,
    renderEntityGazeAvatarSvg,
  } = await import("./entityAvatar.ts");
  const {
    ENTITY_AVATAR_STORAGE_KEY,
    getEntityAvatarSelection,
    loadEntityAvatarsFromStorage,
    resetEntityAvatarStoreForTest,
    setEntityAvatarSelection,
  } = await import("./workbench/sidebar/entityAvatarStore.ts");

  const assertUniqueRootSvgAttrs = (svg: string, label: string) => {
    const openTag = svg.match(/^<svg\b([^>]*)>/)?.[1] ?? "";
    assert.ok(openTag.length > 0, `${label}: must start with <svg ...>`);
    const attrNames = [...openTag.matchAll(/\s([a-zA-Z_:][\w:.-]*)=/g)].map((m) => m[1]);
    assert.strictEqual(
      new Set(attrNames).size,
      attrNames.length,
      `${label}: root <svg> must not contain duplicate XML attributes (${attrNames.join(", ")})`,
    );
  };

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
  assertUniqueRootSvgAttrs(avatarA1, "default gaze");
  assert.ok(
    renderEntityGazeAvatarHtml("Elena", 20).includes('data-avatar-style="dicebear-gaze"'),
    "Entity avatar HTML wrapper must carry data-avatar-style=dicebear-gaze",
  );

  for (const spec of ENTITY_AVATAR_STYLES) {
    const uri = renderEntityAvatarDataUri("@Elena", 20, {
      styleId: spec.id,
      presetSeed: ENTITY_AVATAR_PRESET_SEEDS[0],
    });
    assert.ok(
      uri.startsWith("data:image/svg+xml;charset=utf-8,"),
      `${spec.id}: data URI must use RFC 2397 charset=utf-8 prefix`,
    );
    const decodedSvg = decodeURIComponent(uri.slice("data:image/svg+xml;charset=utf-8,".length));
    assertUniqueRootSvgAttrs(decodedSvg, `builtin:${spec.id}`);
  }

  assert.strictEqual(
    normalizeEntityAvatarSelection({ styleId: "https://example.com/a.png", presetSeed: null }),
    null,
    "External URLs / non-builtin avatar styles must be rejected",
  );
  assert.strictEqual(
    normalizeEntityAvatarSelection({ styleId: "gaze", presetSeed: "arbitrary-custom-seed" }),
    null,
    "Non-builtin preset seeds must be rejected",
  );
  assert.deepStrictEqual(
    normalizeEntityAvatarSelection({ styleId: "planets", presetSeed: ENTITY_AVATAR_PRESET_SEEDS[2] }),
    { styleId: "planets", presetSeed: ENTITY_AVATAR_PRESET_SEEDS[2] },
  );

  // Verify per-project persistence and validation on reload
  resetEntityAvatarStoreForTest();
  const avatarMem = new Map<string, string>();
  const mockAvatarStorage = {
    getItem: (k: string) => avatarMem.get(k) ?? null,
    setItem: (k: string, v: string) => {
      avatarMem.set(k, v);
    },
    removeItem: (k: string) => {
      avatarMem.delete(k);
    },
  };
  setEntityAvatarSelection(
    "proj-a",
    "@Elena",
    { styleId: "voxel-bot", presetSeed: ENTITY_AVATAR_PRESET_SEEDS[1] },
    mockAvatarStorage,
  );
  assert.deepStrictEqual(getEntityAvatarSelection("proj-a", "Elena"), {
    styleId: "voxel-bot",
    presetSeed: ENTITY_AVATAR_PRESET_SEEDS[1],
  });
  assert.strictEqual(getEntityAvatarSelection("proj-b", "Elena"), null);
  assert.ok(avatarMem.has(ENTITY_AVATAR_STORAGE_KEY));

  // Inject an invalid non-builtin entry and ensure reload filters it out
  const persisted = JSON.parse(avatarMem.get(ENTITY_AVATAR_STORAGE_KEY)!) as Record<string, unknown>;
  (persisted["proj-a"] as Record<string, unknown>).BadEntity = {
    styleId: "external",
    presetSeed: "https://evil.invalid/x.png",
  };
  avatarMem.set(ENTITY_AVATAR_STORAGE_KEY, JSON.stringify(persisted));
  loadEntityAvatarsFromStorage(mockAvatarStorage);
  assert.strictEqual(getEntityAvatarSelection("proj-a", "BadEntity"), null);
  assert.deepStrictEqual(getEntityAvatarSelection("proj-a", "Elena"), {
    styleId: "voxel-bot",
    presetSeed: ENTITY_AVATAR_PRESET_SEEDS[1],
  });

  setEntityAvatarSelection("proj-a", "Elena", null, mockAvatarStorage);
  assert.strictEqual(getEntityAvatarSelection("proj-a", "Elena"), null);
  assert.strictEqual(avatarMem.has(ENTITY_AVATAR_STORAGE_KEY), false);
  resetEntityAvatarStoreForTest();
});








test("Circuit breaker counts faults per hook, so successes in other hooks do not mask a broken one", async () => {
  const snap = createMockSnapshot();
  const env = createMockEnvironment(snap);
  const host = new KeystavePluginHost(env);

  await host.registerPlugin(
    defineKeystavePlugin({
      manifest: {
        id: "ext.half-broken",
        name: "Half Broken",
        version: "1.0.0",
        description: "Decorator always throws, CardChip always succeeds",
        slots: ["canvas.decorator", "canvas.cardChip"],
      },
      activate(ctx) {
        ctx.registerCanvasDecorator({
          id: "ext.half-broken.decorator",
          evaluate: () => {
            throw new Error("decorator boom");
          },
        });
        ctx.registerCardActionChip({
          id: "ext.half-broken.chip",
          evaluate: () => null,
        });
      },
    }),
  );

  const nodes = snap.scene!.nodes;
  for (let i = 0; i < KeystavePluginHost.MAX_HOOK_ERRORS_BEFORE_CIRCUIT_BREAK; i++) {
    // Distinct nodes miss the decorator & chip caches, and the chip hook succeeds in between
    host.evaluateNodeDecorators({ ...nodes[0], node_id: `#n-${i}` });
    host.evaluateCardActionChips({ ...nodes[0], node_id: `#n-${i}` });
  }
  const rec = host.getPlugin("ext.half-broken");
  assert.strictEqual(rec?.state, "circuit-broken");
  assert.ok(rec?.error?.includes("canvas.decorator"), rec?.error ?? "");
});

test("canvas.style modules install through the host and leave with their plugin", async () => {
  const snap = createMockSnapshot();
  const installed: string[] = [];
  const env: PluginHostEnvironment = {
    ...createMockEnvironment(snap),
    registerCanvasStyle: (module) => {
      const key = `${module.slot}:${module.id}`;
      installed.push(key);
      return () => {
        installed.splice(installed.indexOf(key), 1);
      };
    },
  };
  const lanterns = (id: string) =>
    defineKeystavePlugin({
      manifest: { id, name: "Lanterns", version: "1.0.0", description: "Corner lanterns", slots: ["canvas.style"] },
      activate(ctx) {
        ctx.registerCanvasStyle({ id: "lanterns", slot: "territory_props", draw: () => {} });
      },
    });

  const host = new KeystavePluginHost(env);
  await host.registerPlugin(lanterns("ext.lanterns"), { forceEnable: true });
  assert.strictEqual(host.getPlugin("ext.lanterns")?.state, "active");
  assert.deepStrictEqual(installed, ["territory_props:lanterns"]);
  assert.ok(host.slots.map("canvas.style").has("territory_props:lanterns"));

  await host.setPluginEnabled("ext.lanterns", false);
  assert.deepStrictEqual(installed, [], "disabling the plugin uninstalls its style module");
  assert.strictEqual(host.slots.map("canvas.style").size, 0);

  // A host without a canvas rejects the module: activation fails and leaves no slot entry behind
  const bareHost = new KeystavePluginHost(createMockEnvironment(snap));
  await bareHost.registerPlugin(lanterns("ext.lanterns-bare"), { forceEnable: true });
  assert.strictEqual(bareHost.getPlugin("ext.lanterns-bare")?.state, "error");
  assert.strictEqual(bareHost.slots.map("canvas.style").size, 0);
});

test("Risk radar canvas marks keep the status hues for statuses (frontend-and-canvas.md §4)", () => {
  const STALE = "#F59E0B";
  const FALSIFIED = "#F43F5E";
  const deltaE = (a: string, b: string): number => {
    const [l1, a1, b1] = hexToOklab(a);
    const [l2, a2, b2] = hexToOklab(b);
    return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
  };
  const chroma = (hex: string): number => {
    const [, a, b] = hexToOklab(hex);
    return Math.hypot(a, b);
  };
  const assessment = (
    status: string,
    level: NodeRiskAssessment["level"],
    downstream = 0,
  ): NodeRiskAssessment => ({
    node: { node_id: "#n-1", status, branch_id: "main" } as unknown as NodeSpatialLayout,
    cleanId: "n-1",
    riskScore: level === "critical" ? 82 : level === "warning" ? 45 : 5,
    level,
    reasons: ["reason"],
    downstreamIds: Array.from({ length: downstream }, (_, i) => `d-${i}`),
    upstreamIds: [],
    hasSourceCitation: true,
  });

  // Critical risk takes the node's own status color, with a solid ring (dashes mean negative / what-if)
  const falsified = resolveRiskRadarNodeDecoration(assessment("falsified", "critical"), 2);
  assert.equal(falsified?.colorHex, FALSIFIED);
  assert.equal(falsified?.ring?.dashed, false);
  const stale = resolveRiskRadarNodeDecoration(assessment("stale", "critical"), 2);
  assert.equal(stale?.colorHex, STALE);
  assert.equal(stale?.ring?.dashed, false);
  const active = resolveRiskRadarNodeDecoration(assessment("active", "critical"), 2);
  assert.ok(active?.badgeText?.startsWith("RISK"));
  assert.equal(active?.ring?.dashed, false);
  for (const status of [STALE, FALSIFIED]) {
    assert.ok(deltaE(active!.colorHex, status) >= 0.15, `active risk must not read as ${status}`);
  }

  // Hubs get a neutral badge; healthy nodes and small fan-outs get none
  const hub = resolveRiskRadarNodeDecoration(assessment("active", "warning", 5), 2);
  assert.ok(hub?.badgeText?.startsWith("HUB"));
  assert.ok(chroma(hub!.colorHex) <= 0.04, `hub badge ${hub!.colorHex} is neutral`);
  assert.equal(resolveRiskRadarNodeDecoration(assessment("active", "warning", 1), 2), null);
  assert.equal(resolveRiskRadarNodeDecoration(assessment("active", "healthy", 5), 2), null);
});

test("Plugin bottom-dock API supports multi-plugin hold reference counting, disposal, and Risk Radar spotlight hold", async () => {
  const snap = createMockSnapshot();
  const env = createMockEnvironment(snap);
  const host = new KeystavePluginHost(env);

  let uiA!: Parameters<Parameters<typeof defineKeystavePlugin>[0]["activate"]>[0]["ui"];
  let uiB!: Parameters<Parameters<typeof defineKeystavePlugin>[0]["activate"]>[0]["ui"];

  await host.registerPlugin(
    defineKeystavePlugin({
      manifest: {
        id: "ext.dock-a",
        name: "Dock A",
        version: "1.0.0",
        description: "Dock holder A",
        slots: [],
      },
      activate(ctx) {
        uiA = ctx.ui;
      },
    }),
    { forceEnable: true },
  );
  await host.registerPlugin(
    defineKeystavePlugin({
      manifest: {
        id: "ext.dock-b",
        name: "Dock B",
        version: "1.0.0",
        description: "Dock holder B",
        slots: [],
      },
      activate(ctx) {
        uiB = ctx.ui;
      },
    }),
    { forceEnable: true },
  );

  assert.deepStrictEqual(uiA.getBottomDockState(), {
    isOpen: false,
    pinned: false,
    heldOpen: false,
    activeTabId: "timeline",
  });

  const holdA = uiA.holdBottomDockOpen({ tabId: "what-if", closeOnDispose: true });
  const holdB = uiB.holdBottomDockOpen({ open: false });
  assert.deepStrictEqual(host.getBottomDockHoldPluginIds(), ["ext.dock-a", "ext.dock-b"]);
  assert.strictEqual(uiA.getBottomDockState().isOpen, true);
  assert.strictEqual(uiA.getBottomDockState().heldOpen, true);

  // Disposing A keeps the dock held open while B still holds a lock
  holdA.dispose();
  assert.strictEqual(host.hasBottomDockHold("ext.dock-a"), false);
  assert.strictEqual(host.hasBottomDockHold("ext.dock-b"), true);
  assert.strictEqual(uiB.getBottomDockState().heldOpen, true);

  // Disabling B automatically releases B's lock and throws on disposed-context calls
  await host.setPluginEnabled("ext.dock-b", false);
  assert.strictEqual(host.hasBottomDockHold(), false);
  assert.throws(() => uiB.holdBottomDockOpen(), /\[Context Disposed\]/);
  assert.throws(() => uiB.setBottomDockOpen(true), /\[Context Disposed\]/);
  void holdB;

  // Risk Radar bottom dock holds the dock open while a spotlight filter is active and releases on reset or tab close
  await host.registerPlugin(createRiskRadarExtensionPlugin(), { forceEnable: true });
  const dockExt = host.slots.map("bottomDock.tab").get("risk-radar")!.ext;
  const filterHandlers = new Map<string, (ev: { stopPropagation: () => void }) => void>();
  dockExt.renderPanel!(
    {
      innerHTML: "",
      querySelector: () => null,
      querySelectorAll: (sel: string) =>
        sel === "[data-risk-dock-filter]"
          ? ["all", "falsified"].map((f) => ({
              dataset: { riskDockFilter: f },
              addEventListener: (_e: string, fn: (ev: { stopPropagation: () => void }) => void) =>
                filterHandlers.set(f, fn),
            }))
          : [],
    } as unknown as HTMLElement,
    snap,
    "zh",
  );

  filterHandlers.get("falsified")!({ stopPropagation() {} });
  assert.strictEqual(host.hasBottomDockHold("ext.risk-radar"), true);

  filterHandlers.get("all")!({ stopPropagation() {} });
  assert.strictEqual(host.hasBottomDockHold("ext.risk-radar"), false);

  filterHandlers.get("falsified")!({ stopPropagation() {} });
  assert.strictEqual(host.hasBottomDockHold("ext.risk-radar"), true);
  host.notifyTabLifecycle("bottomDock.tab", "risk-radar", "close");
  assert.strictEqual(host.hasBottomDockHold("ext.risk-radar"), false);
});

test("canvas.view slot enforces protected/slug IDs, lifecycle dispose, circuit breaker, headless suppression, and pending restore", async () => {
  const prevPluginHost = wb.pluginHost;
  const prevSnap = wb.SNAP;
  const prevRuntimeMode = wb.systemTrayUiState.runtimeMode;
  const origWindow = (globalThis as any).window;
  const memStorage = new Map<string, string>();
  const storageStub = {
    getItem: (k: string) => memStorage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      memStorage.set(k, v);
    },
    removeItem: (k: string) => {
      memStorage.delete(k);
    },
  };

  try {
    (globalThis as any).window = {
      localStorage: storageStub,
      requestIdleCallback: queueMicrotask,
    };
    const snap = createMockSnapshot();
    wb.SNAP = snap as any;

    const env = createMockEnvironment(snap);
    let unregisteredView: string | undefined;
    env.onCanvasViewUnregistered = (viewId) => {
      handleCanvasViewUnregistered(viewId);
      unregisteredView = viewId;
    };
    env.onSlotsChanged = () => syncCanvasViewsWithHost();
    const host = new KeystavePluginHost(env);
    wb.pluginHost = host;
    wb.systemTrayUiState = { ...wb.systemTrayUiState, runtimeMode: "workbench" };

    // 1. Protected IDs & invalid non-slug IDs are rejected
    for (const badId of [
      "builtin",
      "2d",
      "2.5d",
      "3d",
      "2d_workflow",
      "3d_iso",
      "3d_space_zenith",
    ]) {
      const rec = await host.registerPlugin(
        defineKeystavePlugin({
          manifest: {
            id: `ext.protected-${badId}`,
            name: "Protected View Test",
            version: "1.0.0",
            description: "Rejects reserved view id",
            slots: ["canvas.view"],
          },
          activate(ctx) {
            ctx.registerCanvasView({
              id: badId,
              label: "Bad",
              mount() {
                return { reveal() {}, dispose() {} };
              },
            });
          },
        }),
        { forceEnable: true },
      );
      assert.strictEqual(rec.state, "error");
      assert.ok(rec.error?.includes("[Protected Slot ID]"), rec.error ?? "");
    }

    for (const invalidSlug of ["", "bad view", "../escape"]) {
      const rec = await host.registerPlugin(
        defineKeystavePlugin({
          manifest: {
            id: `ext.invalid-${invalidSlug.length}`,
            name: "Invalid Slug View",
            version: "1.0.0",
            description: "Rejects non-slug view id",
            slots: ["canvas.view"],
          },
          activate(ctx) {
            ctx.registerCanvasView({
              id: invalidSlug,
              label: "Bad Slug",
              mount() {
                return { reveal() {}, dispose() {} };
              },
            });
          },
        }),
        { forceEnable: true },
      );
      assert.strictEqual(rec.state, "error");
      assert.ok(rec.error?.includes("[Invalid Slot ID]"), rec.error ?? "");
    }

    // 2. Mount, persistence per project, and dispose + fallback when plugin is stopped
    let mountCount = 0;
    let disposeCount = 0;
    await host.registerPlugin(
      defineKeystavePlugin({
        manifest: {
          id: "ext.view-good",
          name: "Good View",
          version: "1.0.0",
          description: "Valid plugin view",
          slots: ["canvas.view"],
        },
        activate(ctx) {
          ctx.registerCanvasView({
            id: "good-view",
            label: { zh: "好视图", en: "Good View" },
            mount(hostEl) {
              mountCount++;
              const child = { tagName: "DIV", textContent: "mounted" } as unknown as HTMLElement;
              hostEl.appendChild(child);
              return {
                reveal() {},
                dispose() {
                  disposeCount++;
                },
              };
            },
          });
        },
      }),
      { forceEnable: true },
    );

    assert.strictEqual(activateCanvasView("good-view", { persist: true, announce: false }), true);
    assert.strictEqual(wb.activeCanvasViewId, "good-view");
    assert.strictEqual(mountCount, 1);
    assert.strictEqual(JSON.parse(memStorage.get(CANVAS_VIEW_STORAGE_KEY)!)["proj-mock"], "good-view");

    // Disable plugin -> disposes handle and falls back to builtin
    await host.setPluginEnabled("ext.view-good", false);
    assert.strictEqual(disposeCount, 1);
    assert.strictEqual(unregisteredView, "good-view", "The fallback must complete without a disposal error");
    assert.strictEqual(wb.activeCanvasViewId, "builtin");

    // 3. Throwing mount falls back immediately; 3 faults trip circuit-broken
    await host.registerPlugin(
      defineKeystavePlugin({
        manifest: {
          id: "ext.view-bad-mount",
          name: "Bad Mount View",
          version: "1.0.0",
          description: "Throws in mount",
          slots: ["canvas.view"],
        },
        activate(ctx) {
          ctx.registerCanvasView({
            id: "bad-mount",
            label: "Bad Mount",
            mount() {
              throw new Error("mount exploded");
            },
          });
        },
      }),
      { forceEnable: true },
    );
    const origToastAdd = toastManager.add;
    let badMountToastCount = 0;
    (toastManager as { add: typeof toastManager.add }).add = (opts) => {
      if (opts?.data?.badge === "VIEW") {
        badMountToastCount++;
      }
      return origToastAdd(opts);
    };
    try {
      assert.strictEqual(activateCanvasView("bad-mount", { persist: true }), false);
      assert.strictEqual(wb.activeCanvasViewId, "builtin");
      assert.strictEqual(host.getPlugin("ext.view-bad-mount")?.state, "active");
      assert.strictEqual(activateCanvasView("bad-mount", { persist: true }), false);
      assert.strictEqual(activateCanvasView("bad-mount", { persist: true }), false);
      assert.strictEqual(host.getPlugin("ext.view-bad-mount")?.state, "circuit-broken");
      assert.strictEqual(badMountToastCount, 3, "3rd consecutive mount fault must emit only 1 fallback toast");
    } finally {
      (toastManager as { add: typeof toastManager.add }).add = origToastAdd;
    }

    // 4. 3 consecutive reveal faults trip circuit breaker and fall back to builtin
    let revealDisposed = 0;
    await host.registerPlugin(
      defineKeystavePlugin({
        manifest: {
          id: "ext.view-bad-reveal",
          name: "Bad Reveal View",
          version: "1.0.0",
          description: "Throws on reveal",
          slots: ["canvas.view"],
        },
        activate(ctx) {
          ctx.registerCanvasView({
            id: "bad-reveal",
            label: "Bad Reveal",
            mount() {
              return {
                reveal() {
                  throw new Error("reveal fault");
                },
                dispose() {
                  revealDisposed++;
                },
              };
            },
          });
        },
      }),
      { forceEnable: true },
    );
    assert.strictEqual(activateCanvasView("bad-reveal", { persist: false }), true);
    revealOnCanvas({ kind: "fit" });
    revealOnCanvas({ kind: "fit" });
    assert.strictEqual(host.getPlugin("ext.view-bad-reveal")?.state, "active");
    revealOnCanvas({ kind: "fit" });
    assert.strictEqual(host.getPlugin("ext.view-bad-reveal")?.state, "circuit-broken");
    assert.strictEqual(wb.activeCanvasViewId, "builtin");
    assert.strictEqual(revealDisposed, 1);

    // 5. Pending restore when a persisted plugin view registers late, plus headless_mcp suppression
    memStorage.set(CANVAS_VIEW_STORAGE_KEY, JSON.stringify({ "proj-late": "late-view" }));
    resetCanvasViewHostForTest();
    let lateMounts = 0;
    let lateDisposes = 0;
    const lateEnv = createMockEnvironment(snap);
    lateEnv.onCanvasViewUnregistered = (viewId) => handleCanvasViewUnregistered(viewId);
    lateEnv.onSlotsChanged = () => syncCanvasViewsWithHost();
    const lateHost = new KeystavePluginHost(lateEnv);
    wb.pluginHost = lateHost;

    restoreCanvasViewForProject("proj-late");
    assert.strictEqual(wb.activeCanvasViewId, "builtin");
    assert.strictEqual(wb.pendingCanvasViewId, "late-view");

    // Suppress mount in headless_mcp even when restored/activated
    wb.systemTrayUiState = { ...wb.systemTrayUiState, runtimeMode: "headless_mcp" };
    await lateHost.registerPlugin(
      defineKeystavePlugin({
        manifest: {
          id: "ext.late-view",
          name: "Late View",
          version: "1.0.0",
          description: "Activates after project restore",
          slots: ["canvas.view"],
        },
        activate(ctx) {
          ctx.registerCanvasView({
            id: "late-view",
            label: "Late View",
            mount() {
              lateMounts++;
              return {
                reveal() {},
                dispose() {
                  lateDisposes++;
                },
              };
            },
          });
        },
      }),
      { forceEnable: true },
    );
    assert.strictEqual(wb.activeCanvasViewId, "late-view");
    assert.strictEqual(wb.pendingCanvasViewId, null);
    assert.strictEqual(lateMounts, 0, "headless_mcp suppresses plugin view mount");

    wb.systemTrayUiState = { ...wb.systemTrayUiState, runtimeMode: "workbench" };
    syncCanvasViewRuntimeMode();
    assert.strictEqual(lateMounts, 1, "returning to workbench mounts the suppressed view");
    assert.strictEqual(lateDisposes, 0);
  } finally {
    resetCanvasViewHostForTest();
    wb.pluginHost = prevPluginHost;
    wb.SNAP = prevSnap;
    wb.systemTrayUiState = { ...wb.systemTrayUiState, runtimeMode: prevRuntimeMode };
    if (origWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = origWindow;
  }
});

test("Phase A: VaultGraphIndex isolates branches, respects depends_on/negative edges, and computes downstream lazily", () => {
  const snap = createMockSnapshot();
  snap.scene!.nodes = [
    { ...snap.scene!.nodes[0], node_id: "#node-a", branch_id: "main" },
    { ...snap.scene!.nodes[0], node_id: "#node-b", branch_id: "main" },
    { ...snap.scene!.nodes[0], node_id: "#node-dep", branch_id: "main" },
    { ...snap.scene!.nodes[0], node_id: "#node-f", branch_id: "main" },
    { ...snap.scene!.nodes[0], node_id: "#node-alt", branch_id: "what-if/alt" },
    { ...snap.scene!.nodes[0], node_id: "#node-other", branch_id: "what-if/other" },
  ];
  snap.scene!.edges = [
    { source_id: "node-a", target_id: "node-b", branch_id: "main", polarity: "causes", relation: "causes" },
    { source_id: "node-dep", target_id: "node-b", branch_id: "main", polarity: "positive", relation: "depends_on" },
    { source_id: "node-f", target_id: "node-a", branch_id: "main", polarity: "negative", relation: "falsifies" },
    { source_id: "node-a", target_id: "node-alt", branch_id: "what-if/alt", polarity: "causes", relation: "causes" },
    { source_id: "node-a", target_id: "node-other", branch_id: "what-if/other", polarity: "causes", relation: "causes" },
  ];
  snap.active_branch_id = "main";

  const idxMain = getOrBuildVaultGraphIndex(snap);
  assert.strictEqual(
    idxMain.downstreamIdsByNode.size,
    0,
    "getOrBuildVaultGraphIndex must not precompute all-pairs downstream BFS eagerly",
  );
  assert.strictEqual(idxMain.edges.length, 3, "main branch index excludes what-if/* edges");
  assert.strictEqual(
    idxMain.degreeDetailByNode.get("node-a")?.total,
    2,
    "node-a degree counts both main positive and main falsifies edges",
  );
  assert.deepStrictEqual(
    idxMain.upstreamIdsByNode.get("node-a"),
    [],
    "Negative falsifies edge must not be treated as positive causal upstream",
  );
  assert.deepStrictEqual(
    idxMain.upstreamIdsByNode.get("node-dep"),
    ["node-b"],
    "Positive depends_on edge treats target node-b as causal upstream of node-dep",
  );
  assert.deepStrictEqual(idxMain.getDownstreamIds("node-f"), [], "falsifies does not propagate positive downstream");
  assert.deepStrictEqual(
    idxMain.getDownstreamIds("node-a"),
    ["node-b", "node-dep"],
    "Positive downstream walks node-a -> node-b -> node-dep (reverse of depends_on)",
  );
  assert.deepStrictEqual(idxMain.getDownstreamIds("node-b"), ["node-dep"]);
  assert.strictEqual(idxMain.downstreamIdsByNode.size, 3, "Downstream cache populates only for queried nodes");

  snap.active_branch_id = "what-if/alt";
  const idxAlt = getOrBuildVaultGraphIndex(snap);
  assert.notStrictEqual(idxAlt, idxMain);
  assert.strictEqual(idxAlt.edges.length, 4, "what-if/alt includes main + its own edges, excluding what-if/other");
  assert.deepStrictEqual(idxAlt.getDownstreamIds("node-a"), ["node-b", "node-alt", "node-dep"]);
});

test("Phase A: computeSnapshotCacheSignature uses O(1) revision fast-path when snap.revisions is present", () => {
  const snap = createMockSnapshot();
  snap.revisions = { scene: 7, files: 3, mutations: 2, config: 1, tray: 1 };
  const rawNodes = snap.scene!.nodes;
  let nodesReads = 0;
  Object.defineProperty(snap.scene!, "nodes", {
    configurable: true,
    get() {
      nodesReads += 1;
      return rawNodes;
    },
  });

  const sig1 = computeSnapshotCacheSignature(snap, "zh");
  const sig2 = computeSnapshotCacheSignature(snap, "en");
  assert.strictEqual(nodesReads, 0, "Revisioned snapshot signature must not traverse scene.nodes");
  assert.notStrictEqual(sig1, sig2, "Signature must still incorporate language");

  snap.revisions.scene = 8;
  const sig3 = computeSnapshotCacheSignature(snap, "zh");
  assert.notStrictEqual(sig1, sig3, "Bump in revisions.scene must invalidate signature");

  delete snap.revisions;
  const fallbackSig = computeSnapshotCacheSignature(snap, "zh");
  assert.ok(nodesReads > 0, "Revisionless snapshots fall back to structural hashing");
  assert.notStrictEqual(fallbackSig, sig3);
});

test("Phase A: ext.risk-radar invalidates memo cache via settings.onChange and manages rightDrawer container ref cleanly", async () => {
  clearRiskAssessmentMemoCache();
  const snap = createMockSnapshot();
  snap.scene!.nodes[1]!.status = "active";
  snap.scene!.nodes[1]!.sources = ["sources/s.md#L1-L2"];
  let selectCb: ((ev: { selectedNodeIds: string[]; focusedNode: NodeSpatialLayout | null }) => void) | null = null;
  void selectCb;
  const env = createMockEnvironment(snap);
  const host = new KeystavePluginHost(env);
  const mem = new Map<string, string>();
  const prevStorage = (globalThis as Record<string, unknown>).localStorage;
  (globalThis as Record<string, unknown>).localStorage = {
    get length() {
      return mem.size;
    },
    key: (i: number) => Array.from(mem.keys())[i] ?? null,
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => {
      mem.set(k, v);
    },
    removeItem: (k: string) => {
      mem.delete(k);
    },
  };

  try {
    await host.registerPlugin(createRiskRadarExtensionPlugin(), { forceEnable: true });
    const svc = host.slots.getService<RiskRadarService>(RISK_RADAR_SERVICE_ID)!;
    assert.ok(svc, "ext.risk-radar must register RISK_RADAR_SERVICE_ID");
    // node-alpha defaults to critical score? score=15 + hub downstream>=2? Wait: alpha has 1 downstream (beta), score=15 -> healthy
    // Add downstream hub to make node-beta borderline score (criticalThreshold=60 -> critical=45+... wait: set criticalThreshold=40)
    host.setPluginSetting("ext.risk-radar", "criticalThreshold", 40);
    // node-beta has missing @source when cleared -> let's clear source so score = 15 + 24 = 39 < 40 -> warning; raise to critical when criticalThreshold=39? Min is 40!
    // Give node-beta 2 downstream nodes + falsified? Instead score=15+24+16=55! At default crit=60 -> warning; at crit=40 -> critical!
    snap.scene!.nodes[1]!.sources = [];
    snap.scene!.nodes.push(
      { ...snap.scene!.nodes[0], node_id: "#node-c1", branch_id: "main" },
      { ...snap.scene!.nodes[0], node_id: "#node-c2", branch_id: "main" },
    );
    snap.scene!.edges.push(
      { source_id: "node-beta", target_id: "node-c1", branch_id: "main", polarity: "causes", relation: "causes" },
      { source_id: "node-beta", target_id: "node-c2", branch_id: "main", polarity: "causes", relation: "causes" },
    );
    assert.strictEqual(svc.getRiskAssessment("node-beta")?.level, "critical");

    host.setPluginSetting("ext.risk-radar", "criticalThreshold", 80);
    assert.strictEqual(
      svc.getRiskAssessment("node-beta")?.level,
      "warning",
      "settings.onChange inside ext.risk-radar must invalidate risk memo cache synchronously",
    );

    const rightExt = host.slots.map("rightDrawer.tab").get("risk-radar")!.ext;
    let htmlWrites = 0;
    let expandedRankNode = "";
    const mockRankNodes = [
      {
        dataset: { rankNode: "node-alpha" },
        classList: {
          toggle(cls: string, force?: boolean) {
            if (cls === "expanded" && force) expandedRankNode = "node-alpha";
          },
        },
        setAttribute() {},
        addEventListener() {},
      },
      {
        dataset: { rankNode: "node-beta" },
        classList: {
          toggle(cls: string, force?: boolean) {
            if (cls === "expanded" && force) expandedRankNode = "node-beta";
          },
        },
        setAttribute() {},
        addEventListener() {},
      },
    ];
    const container = {
      dataset: {} as Record<string, string>,
      set innerHTML(_v: string) {
        htmlWrites++;
      },
      get innerHTML() {
        return "";
      },
      querySelector(sel: string) {
        if (sel === ".ks-plugin-drawer-wrap" && htmlWrites > 0) {
          return { scrollTop: 0 };
        }
        return null;
      },
      querySelectorAll(sel: string) {
        return sel === "[data-rank-node]" ? mockRankNodes : [];
      },
    } as unknown as HTMLElement;
    const teardown = rightExt.renderView!(container, snap, "zh") as () => void;
    assert.strictEqual(htmlWrites, 1);
    host.emitNodeSelect(["node-alpha"], snap.scene!.nodes[0]!);
    assert.strictEqual(
      expandedRankNode,
      "node-alpha",
      "onNodeSelect updates mounted container via mountedRightDrawerContainer ref",
    );
    teardown?.();
    expandedRankNode = "";
    host.emitNodeSelect(["node-beta"], snap.scene!.nodes[1]!);
    assert.strictEqual(
      expandedRankNode,
      "",
      "Teardown clears mountedRightDrawerContainer reference",
    );
  } finally {
    if (prevStorage === undefined) delete (globalThis as Record<string, unknown>).localStorage;
    else (globalThis as Record<string, unknown>).localStorage = prevStorage;
    clearRiskAssessmentMemoCache();
  }
});

test("Phase A: bootstrap guards EditorBridge to writable sources/* and forwards plain output + risk for agent.tool", async () => {
  const prevPluginHost = wb.pluginHost;
  const prevSnap = wb.SNAP;
  const prevEditorView = wb.editorView;
  const snap = createMockSnapshot();
  snap.active_file_path = "cases/case-alpha.md";
  snap.active_file_content = "---\ntitle: A\n---\n- [fact] #f1 keep\n";

  try {
    wb.pluginHost = null;
    wb.editorView = null;
    wb.SNAP = snap as any;

    assert.strictEqual(isActiveDocumentPluginWritable(), false, "cases/* is read-only to plugin EditorBridge");
    snap.active_file_path = "principles/p-1.md";
    assert.strictEqual(isActiveDocumentPluginWritable(), false, "principles/* is read-only to plugin EditorBridge");
    snap.active_file_path = "sources/note.md";
    (snap as any).read_only_newer_format = true;
    assert.strictEqual(isActiveDocumentPluginWritable(), false, "read_only_newer_format refuses writes");
    (snap as any).read_only_newer_format = false;
    assert.strictEqual(isActiveDocumentPluginWritable(), true, "sources/* in supported format is writable");

    const host = initKeystavePluginSystem();
    let deniedWrite = true;
    await host.registerPlugin(
      defineKeystavePlugin({
        manifest: {
          id: "ext.bootstrap-contract-test",
          name: "Bootstrap Contract Test",
          version: "1.0.0",
          description: "Tests EditorBridge guard and plain agent tool output",
          slots: ["command", "agent.tool"],
        },
        activate(ctx) {
          ctx.registerCommand({
            id: "ext.bootstrap-contract-test.try-write-case",
            title: "Try Write Case",
            run: () => {
              snap.active_file_path = "cases/case-alpha.md";
              const r1 = ctx.editor.replaceActiveFileBody("tamper");
              const r2 = ctx.editor.insertTextAtCursor("tamper");
              deniedWrite = r1 || r2;
            },
          });
          ctx.registerAgentTool({
            name: "structured_json_probe",
            description: "Returns structured object",
            risk: "read",
            parameters: {
              type: "object",
              properties: { topic: { type: "string" } },
              required: ["topic"],
              additionalProperties: false,
            },
            execute: (params) => ({ ok: true, topic: params.topic }),
          });
          ctx.registerAgentTool({
            name: "failing_probe",
            description: "Throws error",
            risk: "read",
            execute: () => {
              throw new Error("boom-from-plugin");
            },
          });
        },
      }),
      { forceEnable: true },
    );

    assert.strictEqual(host.executeCommand("ext.bootstrap-contract-test.try-write-case"), true);
    assert.strictEqual(deniedWrite, false, "EditorBridge must reject writes to cases/*.md");

    syncPluginAgentToolsToPiRuntime();
    const { piAgentRuntime } = await import("./workbench/agent/agentRuntime.ts");
    const jsonTool = (piAgentRuntime.agent.state.tools as any[]).find(
      (t) => t.name === "structured_json_probe",
    );
    assert.ok(jsonTool, "structured_json_probe must sync into piAgentRuntime");
    assert.deepStrictEqual(
      jsonTool.parameters.required,
      ["topic"],
      "Custom agent.tool JSON Schema parameters must be forwarded",
    );
    const okRes = await jsonTool.execute("c-json", { topic: "latency" });
    const okText = okRes.content?.[0]?.text ?? "";
    assert.strictEqual(okText.includes("<span"), false, "LLM tool output must not be wrapped in HTML");
    assert.deepStrictEqual(JSON.parse(okText), { ok: true, topic: "latency" });

    const failTool = (piAgentRuntime.agent.state.tools as any[]).find((t) => t.name === "failing_probe");
    await assert.rejects(() => failTool.execute("c-fail", {}), /boom-from-plugin/);

    // Verify focusNode({ openDoc: true }) routes `principle` tier nodes to `principles/<case_id>.md`
    const prevWin = (globalThis as Record<string, unknown>).window;
    const prevDoc = (globalThis as Record<string, unknown>).document;
    const prevStageMode = wb.activeStageMode;
    const ipcCalls: Array<{ cmd: string; payload: unknown }> = [];
    wb.activeStageMode = "canvas";
    (globalThis as Record<string, unknown>).document = {
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    (globalThis as Record<string, unknown>).window = {
      requestIdleCallback: queueMicrotask,
      __TAURI__: {
        core: {
          invoke: async (cmd: string, args: { command?: string; payload?: unknown }) => {
            if (cmd === "dispatch_ipc") {
              ipcCalls.push({ cmd: String(args.command ?? ""), payload: args.payload });
            }
            return snap;
          },
        },
      },
    };
    try {
      snap.scene!.nodes.push({
        ...snap.scene!.nodes[0],
        node_id: "#prin-1",
        case_id: "prin-doc",
        tier: "principle",
      });
      await host.registerPlugin(
        defineKeystavePlugin({
          manifest: {
            id: "ext.bootstrap-focus-test",
            name: "Bootstrap Focus Test",
            version: "1.0.0",
            description: "Tests principle focusNode routing",
            slots: ["command"],
          },
          activate(ctx) {
            ctx.registerCommand({
              id: "ext.bootstrap-focus-test.open-prin",
              title: "Open Principle",
              run: () => {
                ctx.canvas.focusNode("prin-1", { openDoc: true, select: false });
              },
            });
          },
        }),
        { forceEnable: true },
      );
      host.executeCommand("ext.bootstrap-focus-test.open-prin");
      await new Promise((resolve) => setTimeout(resolve, 10));
      assert.deepStrictEqual(
        ipcCalls.find((c) => c.cmd === "open_markdown_file")?.payload,
        { rel_path: "principles/prin-doc.md" },
        "focusNode({ openDoc: true }) must route principle nodes to principles/<case_id>.md",
      );
    } finally {
      wb.activeStageMode = prevStageMode;
      if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
      else (globalThis as Record<string, unknown>).document = prevDoc;
      if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = prevWin;
    }
  } finally {
    wb.pluginHost = prevPluginHost;
    wb.SNAP = prevSnap;
    wb.editorView = prevEditorView;
    syncPluginAgentToolsToPiRuntime();
  }
});

test("initKeystavePluginSystem falls back stale persisted sidebar tab risk-radar to docs", () => {
  const prevPluginHost = wb.pluginHost;
  const prevSnap = wb.SNAP;
  const prevActiveSidebarTab = wb.activeSidebarTab;
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const snap = createMockSnapshot();

  try {
    (globalThis as Record<string, unknown>).document = {
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    wb.pluginHost = null;
    wb.SNAP = snap as any;
    wb.activeSidebarTab = "risk-radar" as any;

    initKeystavePluginSystem();

    assert.strictEqual(
      wb.activeSidebarTab,
      "docs",
      "Stale persisted sidebar tab 'risk-radar' must fall back to 'docs' on boot",
    );
  } finally {
    if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
    else (globalThis as Record<string, unknown>).document = prevDoc;
    wb.pluginHost = prevPluginHost;
    wb.SNAP = prevSnap;
    wb.activeSidebarTab = prevActiveSidebarTab;
    syncPluginAgentToolsToPiRuntime();
  }
});

test("plugin saves keep their loaded directory across relocation with the same project id", async () => {
  const globals = globalThis as Record<string, unknown>;
  const previous = globals.window;
  let root: string | null = "/original";
  const saves: unknown[][] = [];
  let release!: () => void;
  const firstSave = new Promise<void>((resolve) => { release = resolve; });
  globals.window = {
    __TAURI_INTERNALS__: {
      invoke: async (command: string, args: Record<string, unknown>) => {
        if (command === "plugin_state_load") {
          return {
            global: {}, project_id: args.projectId, project_root: root,
            project: { settings: { probe: { marker: root } } },
          };
        }
        if (command === "plugin_state_save") {
          const data = args.data as { settings: { probe: { marker: string } } };
          saves.push([args.projectId, args.projectRoot, data.settings.probe.marker]);
          if (saves.length === 1) await firstSave;
        }
      },
    },
  };
  try {
    const env = createMockEnvironment(createMockSnapshot());
    env.persistenceBackend = createTauriPluginPersistenceBackend();
    const host = new KeystavePluginHost(env);
    const set = (value: string) => host.setPluginSetting("probe", "marker", value, { scope: "project" });
    await host.hydratePersistenceFromHost("same", root);
    set("first");
    await Promise.resolve();
    set("queued");
    root = "/relocated";
    await host.switchPersistenceProject("same", root);
    assert.equal(host.getPluginSetting("probe", "marker"), root);
    set("new");
    release();
    await host.flushPersistence();
    assert.deepEqual(saves.filter(([, path]) => path === "/original"), [
      ["same", "/original", "first"],
      ["same", "/original", "queued"],
    ]);
    assert.deepEqual(saves.filter(([, path]) => path === "/relocated"), [
      ["same", "/relocated", "new"],
    ]);
    for (const response of [null, "/unexpected"]) {
      root = response;
      await host.switchPersistenceProject("same", "/expected");
      assert.equal(host.getPluginSetting("probe", "marker", "default"), "default");
      set("unbound");
      await host.flushPersistence();
    }
    assert.equal(saves.length, 3);
  } finally {
    release();
    if (previous === undefined) delete globals.window;
    else globals.window = previous;
  }
});

test("legacy plugin settings survive a rejected migration and edits during its retry", async (ctx) => {
  const globals = globalThis as Record<string, unknown>;
  const previous = globals.localStorage;
  const registry = "keystave_plugin_registry_v1";
  const setting = "keystave_plugin_kv::probe::setting::size";
  const note = "keystave_plugin_kv::probe::note";
  const malformed = "keystave_plugin_kv::probe::broken";
  const original = new Map([
    [registry, JSON.stringify({ enabledMap: { probe: true, "ext.risk-radar": true } })],
    [setting, "42"], [note, JSON.stringify("old")], [malformed, "{partial"],
  ]);
  const mem = new Map(original);
  globals.localStorage = {
    get length() { return mem.size; },
    key: (index: number) => [...mem.keys()][index] ?? null,
    getItem: (key: string) => mem.get(key) ?? null,
    removeItem: (key: string) => mem.delete(key),
  };
  try {
    const warning = ctx.mock.method(console, "warn", () => {});
    const env = createMockEnvironment(createMockSnapshot());
    let accept!: () => void;
    const saving = new Promise<void>(resolve => { accept = resolve; });
    const snapshots: unknown[] = [];
    env.persistenceBackend = {
      load: async () => ({
        global: { version: 1, enabledMap: {}, settings: {}, kv: {} },
        project: { version: 1, settings: {}, kv: {} },
        projectRoot: null, projectId: null,
      }),
      saveGlobal: async state => {
        snapshots.push(state);
        if (snapshots.length === 1) throw new Error("a newer process wrote version 2");
        await saving;
      },
      saveProject: async () => {},
    };
    const host = new KeystavePluginHost(env);
    await host.registerPlugin(createRiskRadarExtensionPlugin(), { forceEnable: true });
    await host.setPluginEnabled("ext.risk-radar", false);
    await host.hydratePersistenceFromHost(null);
    await host.flushPersistence();
    assert.equal(warning.mock.callCount(), 1);
    assert.deepEqual(mem, original);
    host.setPluginSetting("probe", "color", "red", { scope: "global" });
    await Promise.resolve();
    assert.equal(snapshots.length, 2);
    assert.deepEqual(mem, original);
    mem.set(note, JSON.stringify("edited elsewhere"));
    accept();
    await host.flushPersistence();
    assert.deepEqual(snapshots[1], {
      version: 1, enabledMap: { probe: true, "ext.risk-radar": false },
      settings: { probe: { size: 42, color: "red" } }, kv: { probe: { note: "old" } },
    });
    assert.deepEqual(mem, new Map([[note, JSON.stringify("edited elsewhere")], [malformed, "{partial"]]));
  } finally {
    if (previous === undefined) delete globals.localStorage;
    else globals.localStorage = previous;
  }
});

test("Phase C.1: Layered host persistence (global + project override, project switch, and one-time localStorage migration)", async () => {
  const prevStorage = (globalThis as Record<string, unknown>).localStorage;
  const mem = new Map<string, string>();
  (globalThis as Record<string, unknown>).localStorage = {
    get length() {
      return mem.size;
    },
    key: (i: number) => Array.from(mem.keys())[i] ?? null,
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => mem.set(k, String(v)),
    removeItem: (k: string) => mem.delete(k),
  };

  try {
    mem.set(
      "keystave_plugin_registry_v1",
      JSON.stringify({
        thirdPartyEnabled: true,
        enabledMap: { "ext.layered-test": true },
        installedThirdPartyUrls: [{ id: "bad", url: "https://x" }],
      }),
    );
    mem.set("keystave_plugin_kv::ext.layered-test::setting::threshold", JSON.stringify(80));
    mem.set("keystave_plugin_kv::ext.layered-test::globalNote", JSON.stringify("hello"));

    let diskGlobal: {
      version: number;
      enabledMap: Record<string, boolean>;
      settings: Record<string, Record<string, unknown>>;
      kv: Record<string, Record<string, unknown>>;
    } = { version: 1, enabledMap: {}, settings: {}, kv: {} };
    const diskProjects = new Map<
      string,
      {
        version: number;
        settings: Record<string, Record<string, unknown>>;
        kv: Record<string, Record<string, unknown>>;
      }
    >();
    diskProjects.set("proj-a", {
      version: 1,
      settings: { "ext.layered-test": { threshold: 55 } },
      kv: { "ext.layered-test": { projKey: "A" } },
    });
    diskProjects.set("proj-b", {
      version: 1,
      settings: {},
      kv: {},
    });

    let globalSaves = 0;
    const snap = createMockSnapshot();
    const env = createMockEnvironment(snap);
    env.persistenceBackend = {
      load: async (pid) => {
        const cleanPid = pid || null;
        return {
          global: {
            version: 1,
            enabledMap: { ...diskGlobal.enabledMap },
            settings: { ...diskGlobal.settings },
            kv: { ...diskGlobal.kv },
          },
          project: cleanPid
            ? (diskProjects.get(cleanPid) ?? { version: 1, settings: {}, kv: {} })
            : { version: 1, settings: {}, kv: {} },
          projectId: cleanPid,
          projectRoot: cleanPid ? `/${cleanPid}` : null,
        };
      },
      saveGlobal: async (state) => {
        globalSaves += 1;
        diskGlobal = JSON.parse(JSON.stringify(state));
      },
      saveProject: async (pid, state) => {
        diskProjects.set(pid, JSON.parse(JSON.stringify(state)));
      },
    };

    let settingChanges: Array<{ key: string; value: unknown }> = [];
    let pluginSettingsBridge: PluginContext["settings"] | null = null;
    let pluginStorageBridge: PluginContext["storage"] | null = null;

    const host = new KeystavePluginHost(env);
    host.registerBuiltinPlugins([
      defineKeystavePlugin({
        manifest: {
          id: "ext.layered-test",
          name: "Layered Test",
          version: "1.0.0",
          description: "Layered persistence test",
          slots: ["command"],
          settingsSchema: [
            {
              key: "threshold",
              label: "Threshold",
              type: "number",
              default: 60,
              min: 10,
              max: 100,
            },
          ],
        },
        activate(ctx) {
          pluginSettingsBridge = ctx.settings;
          pluginStorageBridge = ctx.storage;
          ctx.settings.onChange((key, value) => {
            settingChanges.push({ key, value });
          });
          ctx.registerCommand({ id: "ext.layered-test.cmd", title: "Cmd", run: () => {} });
        },
      }),
    ]);

    // Boot registerBuiltinPlugins must NOT clobber empty disk state before hydrate runs.
    assert.strictEqual(globalSaves, 0);

    await host.hydratePersistenceFromHost("proj-a");
    await host.flushPersistence();

    // Legacy localStorage keys were migrated once into diskGlobal and cleared from localStorage.
    assert.strictEqual(globalSaves, 1);
    assert.strictEqual(mem.size, 0, "migrated legacy localStorage entries must be removed");
    assert.strictEqual(diskGlobal.settings["ext.layered-test"]?.threshold, 80);
    assert.strictEqual(diskGlobal.kv["ext.layered-test"]?.globalNote, "hello");

    // Project A override (55) shadows global (80), while explicit scope reads still distinguish them.
    assert.strictEqual(pluginSettingsBridge!.get("threshold"), 55);
    assert.strictEqual(pluginSettingsBridge!.get("threshold", undefined, { scope: "global" }), 80);
    assert.strictEqual(pluginSettingsBridge!.hasProjectOverride?.("threshold"), true);
    assert.strictEqual(pluginStorageBridge!.get("globalNote", ""), "hello");
    assert.strictEqual(pluginStorageBridge!.get("projKey", "", { scope: "project" }), "A");
    assert.ok(settingChanges.some((c) => c.key === "threshold" && c.value === 55));

    // Write new project KV & global setting -> persists cleanly via flushPersistence.
    pluginStorageBridge!.set("projNote", "alpha", { scope: "project" });
    pluginSettingsBridge!.set("threshold", 90, { scope: "global" });
    await host.flushPersistence();
    assert.strictEqual(diskGlobal.settings["ext.layered-test"]?.threshold, 90);
    assert.strictEqual(diskProjects.get("proj-a")?.kv["ext.layered-test"]?.projNote, "alpha");

    // Switching to project B falls back to global (90) and notifies onChange listeners.
    settingChanges = [];
    await host.switchPersistenceProject("proj-b");
    assert.strictEqual(pluginSettingsBridge!.get("threshold"), 90);
    assert.strictEqual(pluginSettingsBridge!.hasProjectOverride?.("threshold"), false);
    assert.strictEqual(pluginStorageBridge!.get("projKey", "", { scope: "project" }), "");
    assert.deepStrictEqual(settingChanges, [{ key: "threshold", value: 90 }]);

    // Switching back to project A restores its override (55), and persisted enabled=false stops plugin.
    diskGlobal.enabledMap["ext.layered-test"] = false;
    const host2 = new KeystavePluginHost(env);
    host2.registerBuiltinPlugins([
      defineKeystavePlugin({
        manifest: {
          id: "ext.layered-test",
          name: "Layered Test",
          version: "1.0.0",
          description: "Layered persistence test",
          slots: ["command"],
        },
        activate() {},
      }),
    ]);
    assert.strictEqual(host2.getPlugin("ext.layered-test")?.active, true);
    await host2.hydratePersistenceFromHost("proj-a");
    assert.strictEqual(host2.getPlugin("ext.layered-test")?.enabled, false);
    assert.strictEqual(host2.getPlugin("ext.layered-test")?.active, false);
  } finally {
    if (prevStorage === undefined) {
      delete (globalThis as Record<string, unknown>).localStorage;
    } else {
      (globalThis as Record<string, unknown>).localStorage = prevStorage;
    }
  }
});

test("Phase C.2: sanitizePluginHtmlFragment strips SVG handlers, srcdoc, style tags, and data URIs", () => {
  const dirty =
    '<p>Safe</p><svg onload="alert(1)"><circle/></svg><style>body{display:none}</style><iframe srcdoc="<script>1</script>"></iframe><a href="data:text/html,<script>1</script>">x</a><a href="https://example.com">ok</a>';
  const clean = sanitizePluginHtmlFragment(dirty);
  assert.ok(clean.includes("<p>Safe</p>"));
  assert.ok(!clean.includes("onload="));
  assert.ok(!clean.includes("<style"));
  assert.ok(!clean.includes("<iframe"));
  assert.ok(!clean.includes("srcdoc="));
  assert.ok(!clean.includes("data:text/html"));
  assert.ok(clean.includes('href="https://example.com"'));
});

test("Phase C.3: lint.rule memoization, circuit breaker, and ext.risk-radar.lint", async () => {
  let snap = createMockSnapshot();
  const env = createMockEnvironment(snap);
  env.getSnapshot = () => snap;
  const host = new KeystavePluginHost(env);

  let customEvalCalls = 0;
  let throwOnCustom = false;

  host.registerBuiltinPlugins([
    createRiskRadarExtensionPlugin(),
    defineKeystavePlugin({
      manifest: {
        id: "ext.custom-lint",
        name: "Custom Lint",
        version: "1.0.0",
        description: "Lint memoization and fault isolation test",
        slots: ["lint.rule"],
      },
      activate(ctx) {
        ctx.registerLintRule({
          id: "ext.custom-lint.rule",
          title: "Custom Check",
          evaluate(curSnap) {
            customEvalCalls += 1;
            if (throwOnCustom) {
              throw new Error("lint rule boom");
            }
            return [
              {
                code: "CUSTOM_INFO",
                severity: "info",
                caseId: curSnap.vault_files?.[0]?.id,
                message: `Nodes: ${curSnap.scene?.nodes?.length ?? 0}`,
              },
            ];
          },
        });
      },
    }),
  ]);

  // First evaluation runs ext.risk-radar.lint + ext.custom-lint.rule
  const findings1 = host.evaluateLintRules();
  assert.ok(findings1.some((f) => f.pluginId === "ext.risk-radar" && f.code === "RISK_FALSIFIED" && f.nodeId === "node-beta"));
  assert.ok(findings1.some((f) => f.pluginId === "ext.custom-lint" && f.ruleId === "ext.custom-lint.rule" && f.code === "CUSTOM_INFO"));
  assert.strictEqual(customEvalCalls, 1);

  // Repeat call on unchanged snapshot must hit cache
  const findings2 = host.evaluateLintRules();
  assert.strictEqual(findings2, findings1);
  assert.strictEqual(customEvalCalls, 1);

  // Scene mutation invalidates lintCache
  const baseScene = snap.scene!;
  snap = {
    ...snap,
    scene: {
      ...baseScene,
      nodes: [
        ...baseScene.nodes,
        {
          ...baseScene.nodes[0],
          node_id: "#node-gamma",
          content: "Freshly added causal hypothesis",
        },
      ],
    },
  };
  host.evaluateLintRules();
  assert.strictEqual(customEvalCalls, 2);

  // 3 consecutive throws trip ext.custom-lint to circuit-broken without poisoning cache for ext.risk-radar
  throwOnCustom = true;
  for (let i = 0; i < KeystavePluginHost.MAX_HOOK_ERRORS_BEFORE_CIRCUIT_BREAK; i++) {
    const loopScene = snap.scene!;
    snap = {
      ...snap,
      scene: {
        ...loopScene,
        nodes: loopScene.nodes.map((n, idx) =>
          idx === 0 ? { ...n, content: `fault-${i}` } : n,
        ),
      },
    };
    const partial = host.evaluateLintRules();
    assert.ok(partial.some((f) => f.pluginId === "ext.risk-radar"));
  }
  assert.strictEqual(host.getPlugin("ext.custom-lint")?.state, "circuit-broken");
  assert.strictEqual(host.getPlugin("ext.risk-radar")?.state, "active");

  // Clean subsequent evaluation still returns ext.risk-radar findings
  const afterBreak = host.evaluateLintRules();
  assert.ok(afterBreak.some((f) => f.pluginId === "ext.risk-radar" && f.code === "RISK_FALSIFIED"));
});

test("Phase C.3: source.importer & vault.exporter execution, validation, and ext.risk-radar.audit-markdown", async () => {
  const snap = createMockSnapshot();
  const createdDrafts: Array<{ sourceId: string; title: string; content: string }> = [];
  let createSourceHandler: ((draft: { sourceId: string; title: string; content: string }) => Promise<boolean>) | undefined;

  const env = createMockEnvironment(snap);
  env.createSourceFile = (draft) => {
    if (!createSourceHandler) {
      throw new Error("createSourceFile handler disabled for test");
    }
    return createSourceHandler(draft);
  };

  const host = new KeystavePluginHost(env);
  let produceBadDraft = false;

  host.registerBuiltinPlugins([
    createRiskRadarExtensionPlugin(),
    defineKeystavePlugin({
      manifest: {
        id: "ext.md-importer",
        name: "Markdown Importer",
        version: "1.0.0",
        description: "Test importer & fault isolation",
        slots: ["source.importer"],
      },
      activate(ctx) {
        ctx.registerSourceImporter({
          id: "ext.md-importer.notes",
          label: "Import Markdown Notes",
          extensions: [".md"],
          accepts: (input) => (input.sourceName ?? "").endsWith(".md"),
          importSources: (input) => {
            if (produceBadDraft) {
              return [{ sourceId: "  ", title: "", content: "" }];
            }
            return [
              {
                sourceId: "imported-note-1",
                title: "Imported Note",
                content: `# Imported\n\n${input.content}`,
                parentDir: input.targetDir,
              },
            ];
          },
        });
      },
    }),
  ]);

  // Unknown importer
  const missingRes = await host.runSourceImporter("no-such-importer", { content: "x" });
  assert.strictEqual(missingRes.executed, false);

  // Rejected input via `accepts` never trips breaker even when called repeatedly
  for (let i = 0; i < 4; i++) {
    const rej = await host.runSourceImporter("ext.md-importer.notes", {
      sourceName: "ignore.txt",
      content: "hello",
    });
    assert.strictEqual(rej.executed, false);
    assert.ok(rej.error?.includes("rejected"));
  }
  assert.strictEqual(host.getPlugin("ext.md-importer")?.state, "active");

  // Dry-run (`writeToVault: false`) succeeds without invoking host createSourceFile
  const dryRes = await host.runSourceImporter(
    "ext.md-importer.notes",
    { sourceName: "brief.md", content: "Key evidence" },
    { writeToVault: false },
  );
  assert.strictEqual(dryRes.executed, true);
  assert.strictEqual(dryRes.writtenCount, 0);
  assert.strictEqual(dryRes.drafts.length, 1);
  assert.strictEqual(dryRes.drafts[0].sourceId, "imported-note-1");

  // Write mode without host createSourceFile handler reports error cleanly
  const hostNoCreate = new KeystavePluginHost(createMockEnvironment(snap));
  await hostNoCreate.registerPlugin(
    defineKeystavePlugin({
      manifest: {
        id: "ext.no-bridge-imp",
        name: "No Bridge",
        version: "1.0.0",
        description: "Missing createSourceFile test",
        slots: ["source.importer"],
      },
      activate(ctx) {
        ctx.registerSourceImporter({
          id: "ext.no-bridge-imp.notes",
          label: "Import",
          importSources: () => [{ sourceId: "s1", title: "S1", content: "body" }],
        });
      },
    }),
  );
  const noBridgeRes = await hostNoCreate.runSourceImporter("ext.no-bridge-imp.notes", { content: "x" });
  assert.strictEqual(noBridgeRes.executed, true);
  assert.strictEqual(noBridgeRes.writtenCount, 0);
  assert.ok(noBridgeRes.error?.includes("createSourceFile"));

  // Enabled host createSourceFile persists imported drafts
  createSourceHandler = async (draft) => {
    createdDrafts.push(draft);
    return true;
  };
  const writeRes = await host.runSourceImporter("ext.md-importer.notes", {
    sourceName: "brief.md",
    content: "Persisted body",
  });
  assert.strictEqual(writeRes.executed, true);
  assert.strictEqual(writeRes.error, undefined);
  assert.strictEqual(writeRes.writtenCount, 1);
  assert.strictEqual(createdDrafts[0]?.sourceId, "imported-note-1");

  // A project switch during activation must not rebind the imported content.
  const pending = host.runSourceImporter("ext.md-importer.notes", {
    sourceName: "private.md", content: "private body",
  });
  const original = env.getSnapshot;
  env.getSnapshot = () => ({ ...snap, active_project_root: "/other" });
  const stale = await pending;
  env.getSnapshot = original;
  assert.equal(stale.writtenCount, 0);
  assert.match(stale.error ?? "", /project or branch changed/);
  assert.equal(createdDrafts.length, 1);

  // Vault exporter includes ext.risk-radar.audit-markdown
  const exporters = host.listVaultExporters();
  assert.ok(exporters.some((e) => e.id === "ext.risk-radar.audit-markdown"));
  const exportRes = await host.runVaultExporter("ext.risk-radar.audit-markdown");
  assert.strictEqual(exportRes.executed, true);
  assert.strictEqual(exportRes.pluginId, "ext.risk-radar");
  assert.strictEqual(exportRes.artifact?.filename, "proj-mock-risk-audit.md");
  assert.strictEqual(exportRes.artifact?.mimeType, "text/markdown;charset=utf-8");
  assert.ok(exportRes.artifact?.content.includes("#node-beta"));

  // Invalid draft output trips circuit breaker after 3 failures
  produceBadDraft = true;
  for (let i = 0; i < KeystavePluginHost.MAX_HOOK_ERRORS_BEFORE_CIRCUIT_BREAK; i++) {
    const errRes = await host.runSourceImporter(
      "ext.md-importer.notes",
      { sourceName: "bad.md", content: "x" },
      { writeToVault: false },
    );
    assert.ok(errRes.error);
  }
  assert.strictEqual(host.getPlugin("ext.md-importer")?.state, "circuit-broken");
});

test("Phase C.3: declarative activationEvents park plugins in dormant and activate lazily per trigger", async () => {
  const snap = createMockSnapshot();
  const env = createMockEnvironment(snap);
  let diskEnabledMap: Record<string, boolean> = {};
  env.persistenceBackend = {
    load: async () => ({
      global: { version: 1, enabledMap: { ...diskEnabledMap }, settings: {}, kv: {} },
      project: { version: 1, settings: {}, kv: {} },
      projectId: null,
      projectRoot: null,
    }),
    saveGlobal: async () => {},
    saveProject: async () => {},
  };

  const activations: string[] = [];
  let sidebarOpenCount = 0;
  let dockActivateCount = 0;
  let drawerOpenCount = 0;
  let createdNotes = 0;
  env.createSourceFile = async () => {
    createdNotes += 1;
    return true;
  };

  const host = new KeystavePluginHost(env);
  host.registerBuiltinPlugins([
    defineKeystavePlugin({
      manifest: {
        id: "ext.eager-star",
        name: "Eager Star",
        version: "1.0.0",
        description: "Wildcard activation",
        activationEvents: ["*"],
        slots: ["command"],
      },
      activate() {
        activations.push("ext.eager-star");
      },
    }),
    defineKeystavePlugin({
      manifest: {
        id: "ext.eager-startup",
        name: "Eager Startup",
        version: "1.0.0",
        description: "Startup activation",
        activationEvents: ["onStartup"],
        slots: ["command"],
      },
      activate() {
        activations.push("ext.eager-startup");
      },
    }),
    defineKeystavePlugin({
      manifest: {
        id: "ext.lazy-cmd",
        name: "Lazy Command",
        version: "1.0.0",
        description: "Sync command activation",
        activationEvents: ["onCommand:ext.lazy-cmd.ping"],
        slots: ["command"],
      },
      activate(ctx) {
        activations.push("ext.lazy-cmd");
        ctx.registerCommand({ id: "ext.lazy-cmd.ping", title: "Ping", run: () => {} });
      },
    }),
    defineKeystavePlugin({
      manifest: {
        id: "ext.lazy-async-cmd",
        name: "Lazy Async Command",
        version: "1.0.0",
        description: "Async command activation",
        activationEvents: ["onCommand:ext.lazy-async-cmd.go"],
        slots: ["command"],
      },
      async activate(ctx) {
        await Promise.resolve();
        activations.push("ext.lazy-async-cmd");
        ctx.registerCommand({ id: "ext.lazy-async-cmd.go", title: "Go", run: () => {} });
      },
    }),
    defineKeystavePlugin({
      manifest: {
        id: "ext.lazy-slash",
        name: "Lazy Slash",
        version: "1.0.0",
        description: "Slash activation",
        activationEvents: ["onSlashCommand:/lazyslash"],
        slots: ["agent.slashCommand"],
      },
      activate(ctx) {
        activations.push("ext.lazy-slash");
        ctx.registerSlashCommand({
          command: "/lazyslash",
          description: "Lazy slash",
          execute: (args) => `slash:${args}`,
        });
      },
    }),
    defineKeystavePlugin({
      manifest: {
        id: "ext.lazy-tool",
        name: "Lazy Tool",
        version: "1.0.0",
        description: "Tool activation",
        activationEvents: ["onTool:lazy_tool"],
        slots: ["agent.tool"],
      },
      activate(ctx) {
        activations.push("ext.lazy-tool");
        ctx.registerAgentTool({
          name: "lazy_tool",
          description: "Lazy tool",
          risk: "read",
          execute: (params) => ({ ok: true, params }),
        });
      },
    }),
    defineKeystavePlugin({
      manifest: {
        id: "ext.lazy-lint",
        name: "Lazy Lint",
        version: "1.0.0",
        description: "Lint activation",
        activationEvents: ["onLint"],
        slots: ["lint.rule"],
      },
      activate(ctx) {
        activations.push("ext.lazy-lint");
        ctx.registerLintRule({
          id: "ext.lazy-lint.rule",
          title: "Lazy Lint Rule",
          evaluate: () => [{ code: "LAZY_OK", severity: "info", message: "checked" }],
        });
      },
    }),
    defineKeystavePlugin({
      manifest: {
        id: "ext.lazy-imp",
        name: "Lazy Importer",
        version: "1.0.0",
        description: "Import activation",
        activationEvents: ["onImport:lazy-imp.notes"],
        slots: ["source.importer"],
      },
      activate(ctx) {
        activations.push("ext.lazy-imp");
        ctx.registerSourceImporter({
          id: "lazy-imp.notes",
          label: "Lazy Notes",
          importSources: (input) => [{ sourceId: "lazy-1", title: "Lazy", content: input.content }],
        });
      },
    }),
    defineKeystavePlugin({
      manifest: {
        id: "ext.lazy-exp",
        name: "Lazy Exporter",
        version: "1.0.0",
        description: "Export activation",
        activationEvents: ["onExport:lazy-exp.json"],
        slots: ["vault.exporter"],
      },
      activate(ctx) {
        activations.push("ext.lazy-exp");
        ctx.registerVaultExporter({
          id: "lazy-exp.json",
          label: "Lazy JSON",
          format: "json",
          exportVault: () => ({ filename: "lazy.json", mimeType: "application/json", content: "{}" }),
        });
      },
    }),
    defineKeystavePlugin({
      manifest: {
        id: "ext.lazy-tabs",
        name: "Lazy Tabs",
        version: "1.0.0",
        description: "Tab & view activation",
        activationEvents: [
          "onSidebarTab:lazy-side",
          "onBottomDockTab:lazy-dock",
          "onRightDrawerTab:lazy-drawer",
        ],
        slots: ["sidebar.tab", "bottomDock.tab", "rightDrawer.tab"],
      },
      activate(ctx) {
        activations.push("ext.lazy-tabs");
        ctx.registerSidebarTab({
          id: "lazy-side",
          title: "Side",
          icon: "layers",
          render: () => {},
          onOpen: () => {
            sidebarOpenCount += 1;
          },
        });
        ctx.registerBottomDockTab({
          id: "lazy-dock",
          title: "Dock",
          icon: "clock",
          onActivate: () => {
            dockActivateCount += 1;
          },
        });
        ctx.registerRightDrawerTab({
          id: "lazy-drawer",
          title: "Drawer",
          icon: "fileText",
          onOpen: () => {
            drawerOpenCount += 1;
          },
        });
      },
    }),
    defineKeystavePlugin({
      manifest: {
        id: "ext.lazy-view-only",
        name: "Lazy View Only",
        version: "1.0.0",
        description: "Dedicated canvas view activation",
        activationEvents: ["onCanvasView:lazy-view-only"],
        slots: ["canvas.view"],
      },
      activate(ctx) {
        activations.push("ext.lazy-view-only");
        ctx.registerCanvasView({
          id: "lazy-view-only",
          label: "Lazy View Only",
          icon: "layers",
          mount: () => ({ reveal: () => {}, dispose: () => {} }),
        });
      },
    }),
    defineKeystavePlugin({
      manifest: {
        id: "ext.lazy-dep",
        name: "Lazy Dep",
        version: "1.0.0",
        description: "Dormant base dependency",
        activationEvents: ["onCommand:ext.lazy-dep.noop"],
        slots: ["command"],
      },
      activate(ctx) {
        activations.push("ext.lazy-dep");
        ctx.registerService("lazy.service", { ready: true });
        ctx.registerCommand({ id: "ext.lazy-dep.noop", title: "Noop", run: () => {} });
      },
    }),
    defineKeystavePlugin({
      manifest: {
        id: "ext.lazy-child",
        name: "Lazy Child",
        version: "1.0.0",
        description: "Dormant dependent",
        dependencies: ["ext.lazy-dep"],
        activationEvents: ["onCommand:ext.lazy-child.go"],
        slots: ["command"],
      },
      activate(ctx) {
        activations.push("ext.lazy-child");
        const svc = ctx.getService<{ ready: boolean }>("lazy.service");
        ctx.registerCommand({
          id: "ext.lazy-child.go",
          title: "Child Go",
          run: () => {
            assert.strictEqual(svc?.ready, true);
          },
        });
      },
    }),
    defineKeystavePlugin({
      manifest: {
        id: "ext.lazy-reconcile",
        name: "Lazy Reconcile",
        version: "1.0.0",
        description: "Never-triggered persistence reconciliation test",
        activationEvents: ["onCommand:ext.lazy-reconcile.never"],
        slots: ["command"],
      },
      activate() {
        activations.push("ext.lazy-reconcile");
      },
    }),
  ]);

  // Only `*` and `onStartup` plugins activate at boot; all scoped ones sit in `dormant`
  assert.deepStrictEqual(activations, ["ext.eager-star", "ext.eager-startup"]);
  for (const id of [
    "ext.lazy-cmd",
    "ext.lazy-async-cmd",
    "ext.lazy-slash",
    "ext.lazy-tool",
    "ext.lazy-lint",
    "ext.lazy-imp",
    "ext.lazy-exp",
    "ext.lazy-tabs",
    "ext.lazy-view-only",
    "ext.lazy-dep",
    "ext.lazy-child",
    "ext.lazy-reconcile",
  ]) {
    assert.strictEqual(host.getPlugin(id)?.state, "dormant", `${id} should boot in dormant`);
    assert.strictEqual(host.getPlugin(id)?.active, false);
  }

  // Triggering sync command, async command, slash command, tool, lint, importer, exporter, tabs, views
  assert.strictEqual(host.executeCommand("ext.lazy-cmd.ping"), true);
  assert.strictEqual(host.getPlugin("ext.lazy-cmd")?.state, "active");

  assert.strictEqual(await host.executeCommandAsync("ext.lazy-async-cmd.go"), true);
  assert.strictEqual(host.getPlugin("ext.lazy-async-cmd")?.state, "active");

  const slashOut = await host.executeSlashCommand("/lazyslash", "hi");
  assert.strictEqual(slashOut.executed, true);
  assert.strictEqual(slashOut.output, "slash:hi");

  const toolOut = await host.executeAgentTool("lazy_tool", { k: 42 });
  assert.strictEqual(toolOut.executed, true);
  assert.deepStrictEqual(toolOut.output, { ok: true, params: { k: 42 } });

  const lintOut = host.evaluateLintRules();
  assert.ok(lintOut.some((f) => f.pluginId === "ext.lazy-lint" && f.code === "LAZY_OK"));

  const impOut = await host.runSourceImporter("lazy-imp.notes", { content: "body" });
  assert.strictEqual(impOut.executed, true);
  assert.strictEqual(impOut.writtenCount, 1);
  assert.strictEqual(createdNotes, 1);

  const expOut = await host.runVaultExporter("lazy-exp.json");
  assert.strictEqual(expOut.executed, true);
  assert.strictEqual(expOut.artifact?.filename, "lazy.json");

  host.notifyTabLifecycle("sidebar.tab", "lazy-side", "open");
  host.notifyTabLifecycle("bottomDock.tab", "lazy-dock", "activate");
  host.notifyTabLifecycle("rightDrawer.tab", "lazy-drawer", "open");
  assert.strictEqual(sidebarOpenCount, 1);
  assert.strictEqual(dockActivateCount, 1);
  assert.strictEqual(drawerOpenCount, 1);

  const viewTriggered = await host.triggerActivationEvent("onCanvasView:lazy-view-only");
  assert.deepStrictEqual(viewTriggered, ["ext.lazy-view-only"]);
  assert.ok(host.slots.map("canvas.view").has("lazy-view-only"));

  // Dormant dependent wakes its dormant dependency
  assert.strictEqual(host.executeCommand("ext.lazy-child.go"), true);
  assert.strictEqual(host.getPlugin("ext.lazy-dep")?.active, true);
  assert.strictEqual(host.getPlugin("ext.lazy-child")?.active, true);

  // Disabling & re-enabling a never-triggered dormant plugin stays dormant; hydrate respects dormant
  await host.setPluginEnabled("ext.lazy-reconcile", false);
  assert.strictEqual(host.getPlugin("ext.lazy-reconcile")?.state, "disabled");
  await host.setPluginEnabled("ext.lazy-reconcile", true);
  assert.strictEqual(host.getPlugin("ext.lazy-reconcile")?.state, "dormant");

  // Hydrating persisted enabled=true on a dormant plugin (defaultEnabled: false at boot) transitions disabled -> dormant
  diskEnabledMap = { "ext.lazy-reconcile": true };
  const hostHydrate = new KeystavePluginHost(env);
  hostHydrate.registerBuiltinPlugins([
    defineKeystavePlugin({
      manifest: {
        id: "ext.lazy-reconcile",
        name: "Lazy Reconcile",
        version: "1.0.0",
        description: "Hydrate into dormant test",
        defaultEnabled: false,
        activationEvents: ["onCommand:ext.lazy-reconcile.never"],
        slots: ["command"],
      },
      activate() {
        activations.push("ext.lazy-reconcile-hydrate");
      },
    }),
  ]);
  assert.strictEqual(hostHydrate.getPlugin("ext.lazy-reconcile")?.state, "disabled");
  await hostHydrate.hydratePersistenceFromHost(null);
  assert.strictEqual(hostHydrate.getPlugin("ext.lazy-reconcile")?.state, "dormant");
  assert.strictEqual(hostHydrate.getPlugin("ext.lazy-reconcile")?.active, false);

  // Registering a new plugin whose trigger ALREADY fired activates immediately
  await host.registerPlugin(
    defineKeystavePlugin({
      manifest: {
        id: "ext.post-fire",
        name: "Post Fire",
        version: "1.0.0",
        description: "Matches previously fired event",
        activationEvents: ["onCommand:ext.lazy-cmd.ping"],
        slots: ["command"],
      },
      activate() {
        activations.push("ext.post-fire");
      },
    }),
  );
  assert.strictEqual(host.getPlugin("ext.post-fire")?.state, "active");
  assert.ok(activations.includes("ext.post-fire"));
});

test("AgentBridge.openAgentWithPrompt forwards Risk Radar Ask Agent CTA and quarantines disposed contexts", async () => {
  const snap = createMockSnapshot();
  const openedPrompts: string[] = [];
  const selectedCalls: string[][] = [];
  const env: PluginHostEnvironment = {
    ...createMockEnvironment(snap),
    selectNodes: (ids) => {
      selectedCalls.push(ids);
    },
    openAgentWithPrompt: (prompt: string) => {
      openedPrompts.push(prompt);
    },
  };
  const host = new KeystavePluginHost(env);
  await host.registerPlugin(createRiskRadarExtensionPlugin(), { forceEnable: true });

  const riskSvc = host.slots.getService<RiskRadarService>(RISK_RADAR_SERVICE_ID)!;
  const alphaAssessment = riskSvc.getRiskAssessment("node-alpha")!;

  const rightEntry = host.slots.map("rightDrawer.tab").get("risk-radar");
  assert.ok(rightEntry, "Risk radar right drawer tab must be registered");

  let renderedHtml = "";
  const askHandlers: { click?: (e: { stopPropagation: () => void }) => void } = {};
  const mockContainer = {
    dataset: {} as Record<string, string>,
    set innerHTML(val: string) {
      renderedHtml = val;
    },
    get innerHTML() {
      return renderedHtml;
    },
    querySelector: () => null,
    querySelectorAll(sel: string) {
      if (sel === "[data-audit-ask-ai]") {
        return [
          {
            dataset: { auditAskAi: "node-alpha" },
            addEventListener(_ev: string, fn: (e: { stopPropagation: () => void }) => void) {
              askHandlers.click = fn;
            },
          },
        ];
      }
      return [];
    },
  } as unknown as HTMLElement;

  rightEntry.ext.renderView!(mockContainer, snap, "zh");
  assert.ok(renderedHtml.includes("问助理"), "Chinese Risk Radar CTA must read 问助理");
  assert.strictEqual(
    renderedHtml.includes("AI 修复建议"),
    false,
    "Misleading AI 修复建议 label must be removed",
  );

  rightEntry.ext.renderView!(mockContainer, snap, "en");
  assert.ok(renderedHtml.includes("Ask Agent"), "English Risk Radar CTA must read Ask Agent");
  assert.ok(askHandlers.click, "Risk Radar must wire click handler on [data-audit-ask-ai]");

  let stopped = false;
  askHandlers.click({
    stopPropagation: () => {
      stopped = true;
    },
  });
  const expectedPrompt = buildRiskAuditAgentPrompt(alphaAssessment, "en");
  assert.strictEqual(stopped, true);
  assert.deepStrictEqual(selectedCalls, [["node-alpha"]]);
  assert.strictEqual(expectedPrompt.startsWith("/"), false, "Ask Agent prompt must not trigger slash commands");
  assert.ok(expectedPrompt.includes("#node-alpha"));
  assert.deepStrictEqual(openedPrompts, [expectedPrompt]);

  // Verify buildRiskAuditAgentPrompt across all 5 risk profiles in zh & en
  const baseNode = snap.scene!.nodes[0]!;
  const profiles: Array<{ label: string; item: NodeRiskAssessment; zhMustMatch: RegExp; enMustMatch: RegExp }> = [
    {
      label: "falsified",
      item: {
        node: { ...baseNode, node_id: "#f-1", status: "falsified", class: "claim", content: "Old hypothesis" },
        cleanId: "f-1",
        riskScore: 94,
        level: "critical",
        reasons: ["Falsified"],
        downstreamIds: ["d-1", "d-2"],
        upstreamIds: [],
        hasSourceCitation: false,
      },
      zhMustMatch: /已证伪节点 #f-1.*#d-1、#d-2.*缺少 @source/,
      enMustMatch: /falsified node #f-1.*#d-1, #d-2.*missing @source/i,
    },
    {
      label: "stale",
      item: {
        node: { ...baseNode, node_id: "#s-1", status: "stale", class: "decision", content: "Stale plan" },
        cleanId: "s-1",
        riskScore: 65,
        level: "critical",
        reasons: ["Stale"],
        downstreamIds: ["d-3"],
        upstreamIds: ["f-1"],
        hasSourceCitation: true,
      },
      zhMustMatch: /待复核节点 #s-1.*#d-3/,
      enMustMatch: /stale node #s-1.*#d-3/i,
    },
    {
      label: "ungrounded",
      item: {
        node: { ...baseNode, node_id: "#u-1", status: "active", class: "decision", content: "Uncited decision" },
        cleanId: "u-1",
        riskScore: 39,
        level: "warning",
        reasons: ["Missing citation"],
        downstreamIds: [],
        upstreamIds: [],
        hasSourceCitation: false,
      },
      zhMustMatch: /#u-1.*缺少 @source.*sources\//,
      enMustMatch: /#u-1.*@source.*sources\//i,
    },
    {
      label: "hub",
      item: {
        node: { ...baseNode, node_id: "#h-1", status: "active", class: "evidence", content: "Core dependency" },
        cleanId: "h-1",
        riskScore: 47,
        level: "warning",
        reasons: ["High fan-out"],
        downstreamIds: ["a1", "a2", "a3", "a4", "a5"],
        upstreamIds: [],
        hasSourceCitation: true,
      },
      zhMustMatch: /#h-1.*高扇出关键枢纽.*等 5 个节点/,
      enMustMatch: /#h-1.*high fan-out hub.*\+1 more/i,
    },
    {
      label: "healthy",
      item: {
        node: { ...baseNode, node_id: "#ok-1", status: "active", class: "evidence", content: "Verified fact" },
        cleanId: "ok-1",
        riskScore: 15,
        level: "healthy",
        reasons: [],
        downstreamIds: [],
        upstreamIds: [],
        hasSourceCitation: true,
      },
      zhMustMatch: /#ok-1.*论证是否完整/,
      enMustMatch: /#ok-1.*completeness and potential blind spots/i,
    },
  ];
  for (const profile of profiles) {
    const zhPrompt = buildRiskAuditAgentPrompt(profile.item, "zh");
    const enPrompt = buildRiskAuditAgentPrompt(profile.item, "en");
    assert.strictEqual(zhPrompt.startsWith("/"), false, `${profile.label} zh prompt must not start with '/'`);
    assert.strictEqual(enPrompt.startsWith("/"), false, `${profile.label} en prompt must not start with '/'`);
    assert.match(zhPrompt, profile.zhMustMatch, `${profile.label} zh prompt`);
    assert.match(enPrompt, profile.enMustMatch, `${profile.label} en prompt`);
  }

  // Disposed-context quarantine blocks late calls to ctx.agent.openAgentWithPrompt
  let capturedAgent: { openAgentWithPrompt(prompt: string): void } | null = null;
  await host.registerPlugin(
    defineKeystavePlugin({
      manifest: {
        id: "ext.agent-bridge-quarantine",
        name: "Agent Bridge Quarantine Test",
        version: "1.0.0",
        description: "Verifies AgentBridge quarantine after deactivation",
        slots: [],
      },
      activate(ctx) {
        capturedAgent = ctx.agent;
      },
    }),
    { forceEnable: true },
  );

  assert.ok(capturedAgent);
  (capturedAgent as { openAgentWithPrompt(prompt: string): void }).openAgentWithPrompt("/active");
  assert.deepStrictEqual(openedPrompts, [expectedPrompt, "/active"]);

  await host.setPluginEnabled("ext.agent-bridge-quarantine", false);
  assert.throws(
    () => {
      (capturedAgent as { openAgentWithPrompt(prompt: string): void }).openAgentWithPrompt(
        "/zombie",
      );
    },
    /\[Context Disposed\].*agent\.openAgentWithPrompt/,
    "Disposed plugin context must throw [Context Disposed] for agent.openAgentWithPrompt",
  );
  assert.deepStrictEqual(
    openedPrompts,
    [expectedPrompt, "/active"],
    "Disposed plugin context must not invoke env.openAgentWithPrompt",
  );
});

test("Route-3 seam: recall.seedProvider lazy onRecall activation, normalization, fail-open isolation, and circuit breaker", async () => {
  const env = createMockEnvironment(createMockSnapshot());
  const host = new KeystavePluginHost(env);
  const activations: string[] = [];
  let flakyCalls = 0;

  host.registerBuiltinPlugins([
    defineKeystavePlugin({
      manifest: {
        id: "ext.cloud-vector-mock",
        name: "Cloud Vector Mock",
        version: "1.0.0",
        description: "Simulates a lazy semantic vector recall provider",
        slots: ["recall.seedProvider"],
        activationEvents: ["onRecall"],
      },
      activate(ctx) {
        activations.push("ext.cloud-vector-mock");
        ctx.registerRecallSeedProvider({
          id: "cloud-vector",
          label: "Cloud Vector",
          findSeeds: async (q) => {
            if (q.query?.includes("startup")) {
              return [
                { nodeId: "#f-cold", score: 0.93, maxHops: 1 },
                { nodeId: "invalid-zero", score: 0 },
                { nodeId: "invalid-nan", score: Number.NaN },
                { nodeId: "   ", score: 0.8 },
              ];
            }
            return [];
          },
        });
      },
    }),
    defineKeystavePlugin({
      manifest: {
        id: "ext.flaky-vector-mock",
        name: "Flaky Vector Mock",
        version: "1.0.0",
        description: "Always throws to verify fail-open isolation and circuit breaker",
        slots: ["recall.seedProvider"],
        activationEvents: ["onRecall"],
      },
      activate(ctx) {
        activations.push("ext.flaky-vector-mock");
        ctx.registerRecallSeedProvider({
          id: "flaky-vector",
          label: "Flaky Vector",
          findSeeds: async () => {
            flakyCalls += 1;
            throw new Error("503 vector endpoint unavailable");
          },
        });
      },
    }),
  ]);

  // Both start dormant until first recall
  assert.deepStrictEqual(activations, []);
  assert.strictEqual(host.getPlugin("ext.cloud-vector-mock")?.state, "dormant");

  const queryCtx = {
    projectId: "proj-mock",
    branchId: "main",
    query: "startup slow",
    queries: ["performance bottleneck"],
    entities: [],
    caseIds: [],
    tags: [],
    limit: 24,
  };

  // First recall wakes both; flaky provider fails open without dropping cloud-vector seeds
  const seeds1 = await host.collectRecallSeeds(queryCtx);
  assert.deepStrictEqual(activations, ["ext.cloud-vector-mock", "ext.flaky-vector-mock"]);
  assert.deepStrictEqual(seeds1, [
    { node_id: "f-cold", score: 0.93, provider: "cloud-vector", max_hops: 1 },
  ]);
  assert.strictEqual(host.listRecallSeedProviders().length, 2);

  // Two more consecutive failures trip `ext.flaky-vector-mock` into circuit-broken while healthy provider stays active
  await host.collectRecallSeeds(queryCtx);
  await host.collectRecallSeeds(queryCtx);
  assert.strictEqual(flakyCalls, 3);
  assert.strictEqual(host.getPlugin("ext.flaky-vector-mock")?.state, "circuit-broken");
  assert.strictEqual(host.getPlugin("ext.cloud-vector-mock")?.state, "active");

  // Subsequent recall no longer invokes the circuit-broken provider
  const seeds4 = await host.collectRecallSeeds(queryCtx);
  assert.strictEqual(flakyCalls, 3);
  assert.deepStrictEqual(seeds4, [
    { node_id: "f-cold", score: 0.93, provider: "cloud-vector", max_hops: 1 },
  ]);

  // Per-provider result cap sorts descending by score and bounds IPC payload size to `ctx.limit`
  await host.registerPlugin(
    defineKeystavePlugin({
      manifest: {
        id: "ext.chatty-vector-mock",
        name: "Chatty Vector Mock",
        version: "1.0.0",
        description: "Returns many candidates to verify per-provider capping",
        slots: ["recall.seedProvider"],
      },
      activate(ctx) {
        ctx.registerRecallSeedProvider({
          id: "chatty-vector",
          label: "Chatty Vector",
          findSeeds: () => [
            { nodeId: "n-low", score: 0.2 },
            { nodeId: "n-top", score: 0.99 },
            { nodeId: "#n-top", score: 0.85, maxHops: 2 },
            { nodeId: "n-mid", score: 0.6 },
          ],
        });
      },
    }),
    { forceEnable: true },
  );
  const capped = await host.collectRecallSeeds({ ...queryCtx, query: "other", limit: 2 });
  assert.deepStrictEqual(capped, [
    { node_id: "n-top", score: 0.99, provider: "chatty-vector", max_hops: 2 },
    { node_id: "n-mid", score: 0.6, provider: "chatty-vector" },
  ]);

  // Project-switch TOCTOU guard: if snapshot's active project mismatches ctx.projectId, return empty seeds
  const mismatched = await host.collectRecallSeeds({
    ...queryCtx,
    projectId: "proj-other-stale",
    query: "other",
  });
  assert.deepStrictEqual(mismatched, []);

  // Dedup `maxHops` merge must not let a `maxHops: 0` chunk downgrade an omitted chunk (effective default 1),
  // unsafe huge integers (e.g. `1e20`) must be dropped, and huge safe integers clamped to `6`.
  const snap2 = createMockSnapshot();
  const env2 = createMockEnvironment(snap2);
  const host2 = new KeystavePluginHost(env2);
  let midFlightNextProject: string | null = null;
  await host2.registerPlugin(
    defineKeystavePlugin({
      manifest: {
        id: "ext.merge-and-switch-mock",
        name: "Merge & Switch Mock",
        version: "1.0.0",
        description: "Tests maxHops dedup symmetry, clamping, and post-await project-switch TOCTOU",
        slots: ["recall.seedProvider"],
      },
      activate(ctx) {
        ctx.registerRecallSeedProvider({
          id: "merge-vector",
          label: "Merge Vector",
          findSeeds: async () => {
            if (midFlightNextProject !== null) {
              snap2.active_project_id = midFlightNextProject;
            }
            return [
              { nodeId: "n-omitted-first", score: 0.9 },
              { nodeId: "#n-omitted-first", score: 0.4, maxHops: 0 },
              { nodeId: "n-zero-first", score: 0.5, maxHops: 0 },
              { nodeId: "#n-zero-first", score: 0.8 },
              { nodeId: "n-both-zero", score: 0.7, maxHops: 0 },
              { nodeId: "#n-both-zero", score: 0.6, maxHops: 0 },
              { nodeId: "n-clamped", score: 0.55, maxHops: 99 },
              { nodeId: "n-unsafe-int", score: 0.5, maxHops: 1e20 },
            ];
          },
        });
      },
    }),
    { forceEnable: true },
  );
  const merged = await host2.collectRecallSeeds({ ...queryCtx, limit: 10 });
  assert.deepStrictEqual(merged, [
    { node_id: "n-omitted-first", score: 0.9, provider: "merge-vector", max_hops: 1 },
    { node_id: "n-zero-first", score: 0.8, provider: "merge-vector", max_hops: 1 },
    { node_id: "n-both-zero", score: 0.7, provider: "merge-vector", max_hops: 0 },
    { node_id: "n-clamped", score: 0.55, provider: "merge-vector", max_hops: 6 },
    { node_id: "n-unsafe-int", score: 0.5, provider: "merge-vector" },
  ]);

  // Mid-flight project switch or project close during async findSeeds drops stale seeds even for `projectId: "default"`
  midFlightNextProject = "proj-switched-midflight";
  const switchedExplicit = await host2.collectRecallSeeds({ ...queryCtx, projectId: "proj-mock" });
  assert.deepStrictEqual(switchedExplicit, []);

  snap2.active_project_id = "proj-mock";
  const switchedDefault = await host2.collectRecallSeeds({ ...queryCtx, projectId: "default" });
  assert.deepStrictEqual(switchedDefault, []);

  snap2.active_project_id = "proj-mock";
  midFlightNextProject = "";
  const closedMidFlight = await host2.collectRecallSeeds({ ...queryCtx, projectId: "default" });
  assert.deepStrictEqual(closedMidFlight, []);
});

test("ext.semantic-recall preserves legacy Ollama settings and isolates built-in E5", () => {
  assert.equal(normalizeSemanticRecallSettings({}).provider, "builtin");
  assert.equal(normalizeSemanticRecallSettings({ baseUrl: " ", model: "" }).provider, "builtin");
  assert.equal(normalizeSemanticRecallSettings({ baseUrl: "http://localhost:9911" }).provider, "ollama");
  assert.equal(normalizeSemanticRecallSettings({ model: "bge-m3" }).provider, "ollama");
  const openai = normalizeSemanticRecallSettings({ provider: "openai_compat" });
  assert.equal(openai.model, "text-embedding-3-small");
  assert.equal(openai.baseUrl, "https://api.openai.com/v1");
  const local = normalizeSemanticRecallSettings({ ...openai, provider: "builtin", apiKeyEnv: "VECTORS_KEY" });
  assert.equal(local.model, "multilingual-e5-small");
  assert.equal(local.baseUrl, "");
  assert.equal(local.apiKeyEnv, "");
  assert.equal(local.reuseByokKey, false);
});

test("ext.semantic-recall uses the host provider and independent local and external source grants", async () => {
  const globals = globalThis as Record<string, unknown>;
  const previous = globals.window;
  const id = SEMANTIC_RECALL_PLUGIN_ID;
  const root = "/proj-mock";
  const merges: unknown[] = [];
  globals.window = {
    __TAURI_INTERNALS__: {
      invoke: async (command: string, args: Record<string, unknown>) => {
        if (command === "plugin_state_load") {
          return {
            global: { enabled_map: { [id]: true }, settings: {} },
            project_id: "proj-mock", project_root: root,
            // A project cannot set the endpoint, provide its own consent or choose a backend.
            project: { settings: { [id]: {
              provider: "openai_compat", model: "forged", baseUrl: "https://example.org",
              indexLocalSources: true, indexSources: true,
              indexSourcesConsent: { [root]: true }, indexSourcesLocalConsent: { [root]: true },
            } } },
          };
        }
        if (command === "plugin_state_merge_source_index_consent") {
          merges.push(args);
          const key = args.builtin ? "indexSourcesLocalConsent" : "indexSourcesConsent";
          return { settings: { [id]: { [key]: { [root]: true } } } };
        }
      },
    },
  };
  try {
    const env = createMockEnvironment({ ...createMockSnapshot(), active_project_root: root });
    env.persistenceBackend = createTauriPluginPersistenceBackend();
    const host = new KeystavePluginHost(env);
    const requests: SemanticSeedsHostRequest[] = [];
    host.registerBuiltinPlugins([createSemanticRecallExtensionPlugin({
      fetchSeeds: async (request) => { requests.push(request); return []; },
    })]);
    await host.hydratePersistenceFromHost("proj-mock", root);
    const recall = async () => {
      await host.collectRecallSeeds({
        projectId: "proj-mock", branchId: "main", query: "latency",
        queries: [], entities: [], caseIds: [], tags: [], limit: 10,
      });
      return requests.pop()!.settings_override;
    };
    const initial = await recall();
    assert.equal(initial.provider, "builtin");
    assert.equal(initial.model, "multilingual-e5-small");
    assert.equal(initial.base_url, "");
    assert.equal(initial.index_sources, false);
    assert.equal(await host.mergeSemanticSourceIndexConsent(root, true), true);
    assert.equal((await recall()).index_sources, true);
    host.setPluginSetting(id, "provider", "ollama");
    const external = await recall();
    assert.equal(external.provider, "ollama");
    assert.equal(external.model, "bge-m3");
    assert.equal(external.index_sources, false);
    assert.equal(await host.mergeSemanticSourceIndexConsent(root, false), true);
    assert.equal((await recall()).index_sources, true);
    assert.deepEqual(merges, [
      { projectRoot: root, builtin: true }, { projectRoot: root, builtin: false },
    ]);
    host.setPluginSetting(id, "indexLocalSources", false, { scope: "project" });
    host.setPluginSetting(id, "provider", "builtin");
    assert.equal((await recall()).index_sources, false);
    await host.flushPersistence();
  } finally {
    if (previous === undefined) delete globals.window;
    else globals.window = previous;
  }
});

test("Bundled ext.semantic-recall plugin defaults disabled, wakes lazily onRecall, forwards normalized settings, and fails open", async () => {
  const env = {
    ...createMockEnvironment(createMockSnapshot()),
    persistenceBackend: {
      load: async () => ({
        global: { version: 1, enabledMap: {}, settings: {}, kv: {} },
        project: { version: 1, settings: {}, kv: {} },
        projectId: "proj-mock",
        projectRoot: "/proj-mock",
      }),
      saveGlobal: async () => {},
      saveProject: async () => {},
    },
  };
  const host = new KeystavePluginHost(env);
  const calls: Array<Record<string, unknown>> = [];
  let shouldFail = false;

  host.registerBuiltinPlugins([
    createSemanticRecallExtensionPlugin({
      fetchSeeds: async (req) => {
        calls.push(req as unknown as Record<string, unknown>);
        if (shouldFail) {
          throw new Error("Ollama unavailable");
        }
        return [{ nodeId: "#f-cold", score: 0.91, maxHops: 1 }];
      },
    }),
  ]);

  // 1. Default disabled — does not wake or fetch seeds on recall
  const rec0 = host.getPlugin(SEMANTIC_RECALL_PLUGIN_ID);
  assert.ok(rec0);
  assert.strictEqual(rec0.enabled, false);
  assert.strictEqual(rec0.state, "disabled");
  assert.deepStrictEqual(
    await host.collectRecallSeeds({
      projectId: "proj-mock",
      branchId: "main",
      query: "startup slow",
      queries: ["performance bottleneck"],
      entities: [],
      caseIds: [],
      tags: [],
      limit: 12,
    }),
    [],
  );
  assert.strictEqual(calls.length, 0);

  // 2. Enabling interactively activates the plugin and registers its recall.seedProvider slot
  await host.setPluginEnabled(SEMANTIC_RECALL_PLUGIN_ID, true);
  assert.strictEqual(host.getPlugin(SEMANTIC_RECALL_PLUGIN_ID)?.state, "active");

  host.setPluginSetting(SEMANTIC_RECALL_PLUGIN_ID, "provider", "openai_compat");
  host.setPluginSetting(SEMANTIC_RECALL_PLUGIN_ID, "baseUrl", "https://api.openai.com/v1");
  host.setPluginSetting(SEMANTIC_RECALL_PLUGIN_ID, "model", "text-embedding-3-small");
  host.setPluginSetting(SEMANTIC_RECALL_PLUGIN_ID, "minScore", 0.55);
  // P1-5: integer schema setting (`step: 1`) must round floats cleanly in persistence store
  host.setPluginSetting(SEMANTIC_RECALL_PLUGIN_ID, "topK", 11.6);
  assert.strictEqual(host.getPluginSetting(SEMANTIC_RECALL_PLUGIN_ID, "topK", 12), 12);

  const seeds = await host.collectRecallSeeds({
    projectId: "proj-mock",
    branchId: "main",
    query: "startup slow",
    queries: ["performance bottleneck"],
    entities: [],
    caseIds: ["case-old"],
    tags: ["legacy"],
    classes: ["decision"],
    maturity: ["settled"],
    asOfTime: "2026-02-01",
    hopDepth: 0,
    includePrinciples: false,
    includeFolded: true,
    limit: 20,
  });
  assert.deepStrictEqual(seeds, [
    { node_id: "f-cold", score: 0.91, provider: SEMANTIC_RECALL_PLUGIN_ID, max_hops: 1 },
  ]);
  assert.strictEqual(calls.length, 1);
  assert.strictEqual((calls[0].settings_override as Record<string, unknown>).provider, "openai_compat");
  assert.strictEqual((calls[0].settings_override as Record<string, unknown>).min_score, 0.55);
  assert.strictEqual(calls[0].limit, 12);
  // P1-4 & P2-6: scope & facet filters forwarded to host semantic seed IPC
  assert.deepStrictEqual(calls[0].case_ids, ["case-old"]);
  assert.deepStrictEqual(calls[0].tags, ["legacy"]);
  assert.deepStrictEqual(calls[0].classes, ["decision"]);
  assert.deepStrictEqual(calls[0].maturity, ["settled"]);
  assert.strictEqual(calls[0].as_of_time, "2026-02-01");
  assert.strictEqual(calls[0].hop_depth, 0);
  assert.strictEqual(calls[0].include_principles, false);
  assert.strictEqual(calls[0].include_folded, true);

  // 2b. Fresh boot with persisted `enabledMap` parks in `dormant` until first `onRecall`
  const bootSavedPayloads: Array<Record<string, unknown>> = [];
  const bootHost = new KeystavePluginHost({
    ...createMockEnvironment(createMockSnapshot()),
    persistenceBackend: {
      load: async () => ({
        global: {
          version: 1,
          enabledMap: { [SEMANTIC_RECALL_PLUGIN_ID]: true },
          settings: {},
          kv: {},
        },
        project: { version: 1, settings: {}, kv: {} },
        projectId: "proj-mock",
        projectRoot: "/proj-mock",
      }),
      saveGlobal: async (payload) => {
        bootSavedPayloads.push(payload.settings[SEMANTIC_RECALL_PLUGIN_ID] ?? {});
      },
      saveProject: async () => {},
    },
  });
  const lazyFetches: SemanticSeedsHostRequest[] = [];
  bootHost.registerBuiltinPlugins([
    createSemanticRecallExtensionPlugin({
      fetchSeeds: async (request) => {
        lazyFetches.push(request);
        return [{ nodeId: "f-lazy", score: 0.88 }];
      },
    }),
  ]);
  await bootHost.hydratePersistenceFromHost("proj-mock");
  // Round-3 P1-2: synchronous multi-field updates coalesce into ONE atomic `saveGlobal` call
  bootHost.setPluginSetting(SEMANTIC_RECALL_PLUGIN_ID, "provider", "openai_compat");
  bootHost.setPluginSetting(SEMANTIC_RECALL_PLUGIN_ID, "baseUrl", "https://api.openai.com/v1");
  bootHost.setPluginSetting(SEMANTIC_RECALL_PLUGIN_ID, "model", "text-embedding-3-small");
  await bootHost.flushPersistence();
  assert.strictEqual(bootSavedPayloads.length, 1);
  assert.strictEqual(bootSavedPayloads[0].provider, "openai_compat");
  assert.strictEqual(bootSavedPayloads[0].baseUrl, "https://api.openai.com/v1");
  assert.strictEqual(bootSavedPayloads[0].model, "text-embedding-3-small");

  assert.strictEqual(bootHost.getPlugin(SEMANTIC_RECALL_PLUGIN_ID)?.state, "dormant");
  assert.strictEqual(lazyFetches.length, 0);
  const query = {
    projectId: "proj-mock",
    branchId: "main",
    query: "latency",
    queries: [],
    entities: [],
    caseIds: [],
    tags: [],
    limit: 10,
  };
  const lazySeeds = await bootHost.collectRecallSeeds(query);
  assert.strictEqual(bootHost.getPlugin(SEMANTIC_RECALL_PLUGIN_ID)?.state, "active");
  assert.strictEqual(lazyFetches.length, 1);
  assert.deepStrictEqual(lazySeeds, [
    { node_id: "f-lazy", score: 0.88, provider: SEMANTIC_RECALL_PLUGIN_ID },
  ]);

  // Missing thresholds must reach Rust as missing, even through real schema fallback on boot.
  assert.ok(!("minScore" in bootSavedPayloads[0]));
  assert.ok(!("min_score" in lazyFetches[0].settings_override));
  bootHost.setPluginSetting(SEMANTIC_RECALL_PLUGIN_ID, "minScore", 0.305);
  bootHost.setPluginSetting(SEMANTIC_RECALL_PLUGIN_ID, "model", "multilingual-e5-base");
  await bootHost.collectRecallSeeds(query);
  assert.strictEqual(lazyFetches[1].settings_override.min_score, 0.305);
  bootHost.resetPluginSettings(SEMANTIC_RECALL_PLUGIN_ID, "minScore");
  await bootHost.flushPersistence();
  assert.ok(!("minScore" in bootSavedPayloads.at(-1)!));
  await bootHost.collectRecallSeeds(query);
  assert.strictEqual(lazyFetches[2].settings_override.model, "multilingual-e5-base");
  assert.ok(!("min_score" in lazyFetches[2].settings_override));

  // 3. Structural recall (no query/queries) skips host fetch
  const emptyStructural = await host.collectRecallSeeds({
    projectId: "proj-mock",
    branchId: "main",
    queries: [],
    entities: ["Alice"],
    caseIds: [],
    tags: [],
    limit: 12,
  });
  assert.deepStrictEqual(emptyStructural, []);
  assert.strictEqual(calls.length, 1);

  // 4. Three consecutive backend errors fail open and trip circuit breaker
  shouldFail = true;
  for (let i = 0; i < 3; i++) {
    assert.deepStrictEqual(
      await host.collectRecallSeeds({
        projectId: "proj-mock",
        branchId: "main",
        query: "startup slow",
        queries: [],
        entities: [],
        caseIds: [],
        tags: [],
        limit: 12,
      }),
      [],
    );
  }
  assert.strictEqual(host.getPlugin(SEMANTIC_RECALL_PLUGIN_ID)?.state, "circuit-broken");
});



test("unavailable and newer plugin layers cannot migrate or flush over the original files", async () => {
  const globals = globalThis as Record<string, unknown>;
  const previous = globals.window;
  try {
    for (const blocked of ["project", "global"]) {
      for (const future of [true, false]) {
        const saved: string[] = [];
        const layer = (scope: string) => ({
          version: blocked === scope && future ? 2 : 1,
          settings: { probe: { marker: scope } },
        });
        globals.window = {
          __TAURI_INTERNALS__: {
            invoke: async (command: string, args: Record<string, unknown>) => {
              if (command === "plugin_state_load") {
                return {
                  global: layer("global"), project: layer("project"),
                  project_id: "p", project_root: "/p", [blocked + "_unavailable"]: !future,
                };
              }
              if (command === "plugin_state_save") saved.push(String(args.scope));
            },
          },
        };
        const env = createMockEnvironment(createMockSnapshot());
        env.persistenceBackend = createTauriPluginPersistenceBackend();
        const host = new KeystavePluginHost(env);
        await host.hydratePersistenceFromHost("p", "/p");
        const writable = blocked === "global" ? "project" : "global";
        assert.equal(host.getPluginSetting("probe", "marker"), writable);
        host.setPluginSetting("probe", "marker", "one", { scope: "global" });
        host.setPluginSetting("probe", "marker", "two", { scope: "project" });
        await host.flushPersistence();
        assert.deepEqual(saved, [writable]);
      }
    }
  } finally {
    if (previous === undefined) delete globals.window;
    else globals.window = previous;
  }
});
