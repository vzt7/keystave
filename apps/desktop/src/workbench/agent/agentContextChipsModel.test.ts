import assert from "node:assert/strict";
import test from "node:test";
import { CONTEXT_CHIP_LIMIT, layoutContextChips } from "./agentContextChipsModel.ts";
import type { AgentContextItem } from "./agentTypes.ts";

const chip = (key: string, pinned = false): AgentContextItem => ({
  key,
  kind: "node",
  value: key,
  label: `#${key}`,
  removable: true,
  pinned,
});

test("pinned (@) chips come first, newest first, then the ones following the canvas", () => {
  const items = [chip("canvas"), chip("a", true), chip("b", true)];
  const { visible, hiddenCount } = layoutContextChips(items, new Set(), false);
  assert.deepEqual(visible.map((v) => v.item.key), ["b", "a", "canvas"]);
  assert.equal(hiddenCount, 0);
});

test("a chip absent from the previous render is marked new", () => {
  const items = [chip("old"), chip("fresh", true)];
  const { visible } = layoutContextChips(items, new Set(["old"]), false);
  assert.deepEqual(
    visible.map((v) => [v.item.key, v.isNew]),
    [
      ["fresh", true],
      ["old", false],
    ],
  );
});

test("past the limit the rest fold into +N, and a just-added @ chip stays in view", () => {
  const items = [chip("c1"), chip("c2"), chip("c3"), chip("c4"), chip("new", true)];
  const folded = layoutContextChips(items, new Set(["c1", "c2", "c3", "c4"]), false);
  assert.equal(folded.visible.length, CONTEXT_CHIP_LIMIT);
  assert.equal(folded.hiddenCount, items.length - CONTEXT_CHIP_LIMIT);
  assert.equal(folded.visible[0].item.key, "new");
  const expanded = layoutContextChips(items, new Set(), true);
  assert.equal(expanded.visible.length, items.length);
  assert.equal(expanded.hiddenCount, 0);
});

test("layout does not reorder the caller's array", () => {
  const items = [chip("x"), chip("y", true)];
  layoutContextChips(items, new Set(), false);
  assert.deepEqual(items.map((i) => i.key), ["x", "y"]);
});
