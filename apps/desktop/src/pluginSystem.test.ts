import assert from "node:assert/strict";
import test from "node:test";
import {
  type PluginHostEnvironment,
  KeystonePluginHost,
  createBuiltinCorePlugins,
  createRiskRadarExtensionPlugin,
} from "./pluginSystem.ts";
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
  const uninstalled = await host.uninstallPlugin("builtin.core.vault-views");
  assert.strictEqual(uninstalled, false, "Built-in plugins cannot be uninstalled");
});
