import assert from "node:assert/strict";
import test from "node:test";

import {
  CARD_SLOT_HEIGHT,
  CARD_SLOT_WIDTH,
  KeystoneWorkbenchIpcClient,
  extractNodeIdAtCursorLine,
  rasterizeNodeCardToRgba8,
  reassembleMarkdownFrontmatterAndBody,
  renderWorkbenchHudHtml,
  scanKeystoneLineTokens,
  splitMarkdownFrontmatterAndBody,
} from "./index.ts";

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

test("Offscreen 2D Canvas rasterizer generates 128x64 RGBA8 bitmap for CJK node cards", () => {
  const activeCard = rasterizeNodeCardToRgba8({
    node_id: "#f-101",
    node_type: "fact",
    status: "active",
    event_time: "2026-06-17",
    recorded_at: "2026-06-17",
    invalidated_at: null,
    entities: ["W女士"],
    content: "签署合作意向书但未约定违约止损条款",
  });

  assert.equal(activeCard.width, CARD_SLOT_WIDTH);
  assert.equal(activeCard.height, CARD_SLOT_HEIGHT);
  assert.equal(activeCard.rgba8.byteLength, CARD_SLOT_WIDTH * CARD_SLOT_HEIGHT * 4);
  assert.ok(activeCard.glyph_pixel_count > 100);

  // Top-left border pixel is Sacred Gold [245, 166, 35, 255]
  assert.equal(activeCard.rgba8[0], 245);
  assert.equal(activeCard.rgba8[1], 166);
  assert.equal(activeCard.rgba8[2], 35);

  const falsifiedCard = rasterizeNodeCardToRgba8({
    node_id: "#n-301",
    node_type: "idea",
    status: "falsified",
    event_time: "2026-06-18",
    recorded_at: "2026-06-18",
    invalidated_at: "2026-06-26",
    entities: ["W女士"],
    content: "无需正式协议即可先行投入研发",
  });
  // Top-left border pixel is Crimson [255, 59, 48, 255]
  assert.equal(falsifiedCard.rgba8[0], 255);
  assert.equal(falsifiedCard.rgba8[1], 59);
  assert.equal(falsifiedCard.rgba8[2], 48);
});

test("CodeMirror 6 Live-Preview scanner tokenizes Keystone pills and resolves cursor node ID", () => {
  const line = "- [note] #n-301 (falsified @2026-06-26) @2026-06-18 @W女士 假说内容";
  const tokens = scanKeystoneLineTokens(line, 0);

  const kinds = tokens.map((t) => t.kind);
  assert.ok(kinds.includes("node_type"));
  assert.ok(kinds.includes("node_id"));
  assert.ok(kinds.includes("status_falsified"));
  assert.ok(kinds.includes("date_tag"));
  assert.ok(kinds.includes("entity_tag"));

  const edgeLine = "  ! falsifies: #n-301";
  const edgeTokens = scanKeystoneLineTokens(edgeLine, 0);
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

test("KeystoneWorkbenchIpcClient dispatches all IPC commands and Obsidian file operations", async () => {
  const invokedCalls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
  const client = new KeystoneWorkbenchIpcClient(async <T>(cmd: string, args?: Record<string, unknown>) => {
    invokedCalls.push({ cmd, args });
    return {} as T;
  });

  // 1. set_viewport_dimension & shortcuts 1 / 2 / 3
  await client.handleViewportShortcut("3");
  assert.equal(client.getSnapshot().active_dimension, "3d");
  await client.handleViewportShortcut("1");
  assert.equal(client.getSnapshot().active_dimension, "2d");
  await client.setViewportDimension("2.5d");
  assert.equal(client.getSnapshot().active_dimension, "2.5d");

  // 2. set_scrubber_timestamp
  await client.setScrubberTimestamp("2026-06-20");
  assert.equal(client.getSnapshot().scrubber_timestamp, "2026-06-20");
  assert.equal(client.getSnapshot().latest_frame.restored_falsified_nodes_at_scrubber, 1);

  // 3. highlight_entity_thread
  await client.highlightEntityThread("W女士");
  assert.equal(client.getSnapshot().highlighted_entity, "W女士");

  // 4. set_visual_theme
  await client.setVisualTheme("blueprint_cad");
  assert.equal(client.getSnapshot().active_theme_id, "blueprint_cad");

  // 5. set_active_branch
  await client.setActiveBranch("what-if/accept-offer", true);
  assert.equal(client.getSnapshot().active_branch_id, "what-if/accept-offer");

  // 6. submit_cmd_k_dump
  const beforeNodes = client.getSnapshot().latest_frame.node_count;
  await client.submitCmdKDump("2026-06-26 发现 @W女士 违约，立即触发止损条款", "2025-w-partnership");
  assert.equal(client.getSnapshot().latest_frame.node_count, beforeNodes + 1);

  // 7. undo_last_mutation
  const latestMutationId = client.getSnapshot().recent_mutations[0].mutation_id;
  await client.undoLastMutation(latestMutationId);
  assert.equal(client.getSnapshot().latest_frame.node_count, beforeNodes);

  // 8. open_markdown_file & save_markdown_file
  await client.openMarkdownFile("principles/core-principles.md");
  assert.equal(client.getSnapshot().active_file_path, "principles/core-principles.md");
  await client.saveMarkdownFile("principles/core-principles.md", "# Updated Principles\n");
  assert.equal(client.getSnapshot().active_file_content, "# Updated Principles\n");

  const cmdNames = invokedCalls.map((c) => c.cmd);
  assert.ok(cmdNames.includes("set_viewport_dimension"));
  assert.ok(cmdNames.includes("set_scrubber_timestamp"));
  assert.ok(cmdNames.includes("highlight_entity_thread"));
  assert.ok(cmdNames.includes("set_visual_theme"));
  assert.ok(cmdNames.includes("set_active_branch"));
  assert.ok(cmdNames.includes("submit_cmd_k_dump"));
  assert.ok(cmdNames.includes("undo_last_mutation"));
  assert.ok(cmdNames.includes("open_markdown_file"));
  assert.ok(cmdNames.includes("save_markdown_file"));
});

test("renderWorkbenchHudHtml renders Obsidian Split IDE panes and CodeMirror 6 mount", async () => {
  const client = new KeystoneWorkbenchIpcClient();
  await client.setScrubberTimestamp("2026-06-20");
  const html = renderWorkbenchHudHtml(client.getSnapshot());

  assert.ok(html.includes("keystone-obsidian-ide"));
  assert.ok(html.includes("obsidian-left-sidebar"));
  assert.ok(html.includes("codemirror-mount"));
  assert.ok(html.includes("obsidian-graph-pane"));
  assert.ok(html.includes("Time-Travel Scrubber"));
  assert.ok(html.includes("2026-06-20"));
  assert.ok(html.includes("cmd-k-dump-bar"));
});
