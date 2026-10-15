import assert from "node:assert/strict";
import test from "node:test";

import {
  CARD_SLOT_HEIGHT,
  CARD_SLOT_WIDTH,
  KeystoneWorkbenchIpcClient,
  rasterizeNodeCardToRgba8,
  renderWorkbenchHudHtml,
} from "./index.ts";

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

test("KeystoneWorkbenchIpcClient dispatches all 7 Tauri v2 IPC commands and keyboard shortcuts", async () => {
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

  const cmdNames = invokedCalls.map((c) => c.cmd);
  assert.ok(cmdNames.includes("set_viewport_dimension"));
  assert.ok(cmdNames.includes("set_scrubber_timestamp"));
  assert.ok(cmdNames.includes("highlight_entity_thread"));
  assert.ok(cmdNames.includes("set_visual_theme"));
  assert.ok(cmdNames.includes("set_active_branch"));
  assert.ok(cmdNames.includes("submit_cmd_k_dump"));
  assert.ok(cmdNames.includes("undo_last_mutation"));
});

test("renderWorkbenchHudHtml renders all 4 HUD zones and reflects state updates", async () => {
  const client = new KeystoneWorkbenchIpcClient();
  await client.setScrubberTimestamp("2026-06-20");
  const html = renderWorkbenchHudHtml(client.getSnapshot());

  assert.ok(html.includes("hud-top-bar"));
  assert.ok(html.includes("wgpu-viewport-host"));
  assert.ok(html.includes("CASE &amp; ACTIVITY DRAWER"));
  assert.ok(html.includes("Time-Travel Scrubber"));
  assert.ok(html.includes("2026-06-20"));
  assert.ok(html.includes("cmd-k-dump-bar"));
  assert.ok(html.includes("Undo This Write"));
});
