import assert from "node:assert/strict";
import test from "node:test";
import {
  buildConversationMenuItems,
  extractionSourceLabel,
  feedScrollAfterRender,
  filterConversationMenuItems,
  relativeTime,
} from "./agentConversationModel.ts";

test("conversation times read as minutes, hours and days, then a date", () => {
  const now = Date.UTC(2026, 10, 6, 12, 0, 0);
  assert.deepEqual(relativeTime(now - 20_000, now), { unit: "now" });
  assert.deepEqual(relativeTime(now + 5_000, now), { unit: "now" }, "a clock skew is not negative");
  assert.deepEqual(relativeTime(now - 5 * 60_000, now), { unit: "minutes", n: 5 });
  assert.deepEqual(relativeTime(now - 3 * 3_600_000, now), { unit: "hours", n: 3 });
  assert.deepEqual(relativeTime(now - 2 * 86_400_000, now), { unit: "days", n: 2 });
  const old = relativeTime(now - 30 * 86_400_000, now);
  assert.equal(old.unit, "date");
  assert.match((old as { date: string }).date, /^2026-10-0[67]$/);
});

test("menu rows mark the open conversation, name untitled ones and drop duplicates", () => {
  const rows = [
    { id: "c-2", title: "提炼 · notes.md#L1", updatedAtMs: 2 },
    { id: "default", title: "  ", updatedAtMs: 1 },
    { id: "c-2", title: "dup", updatedAtMs: 0 },
  ];
  assert.deepEqual(buildConversationMenuItems(rows, "default", "未命名对话"), [
    { id: "c-2", label: "提炼 · notes.md#L1", updatedAtMs: 2, active: false },
    { id: "default", label: "未命名对话", updatedAtMs: 1, active: true },
  ]);
  assert.equal(
    buildConversationMenuItems(rows, "c-new", "x").some((i) => i.active),
    false,
    "a new empty conversation is not listed",
  );
  assert.deepEqual(
    buildConversationMenuItems(rows, "default", "未命名对话", {
      busyIds: new Set(["c-2"]),
      pendingConfirmIds: new Set(["c-2"]),
    }),
    [
      { id: "c-2", label: "提炼 · notes.md#L1", updatedAtMs: 2, active: false, busy: true, needsConfirm: true },
      { id: "default", label: "未命名对话", updatedAtMs: 1, active: true },
    ],
  );
});

test("an extraction's conversation is named after the source and the selected lines", () => {
  assert.equal(
    extractionSourceLabel("sources/2026-06-26-due-diligence-raw.md", "L1"),
    "2026-06-26-due-diligence-raw.md#L1",
  );
  assert.equal(extractionSourceLabel("sources/a.md", "#L3-L9"), "a.md#L3-L9");
  assert.equal(extractionSourceLabel("sources/a.md"), "a.md");
});

test("the conversation search keeps rows whose title has every term, ignoring case and width", () => {
  const items = buildConversationMenuItems(
    [
      { id: "a", title: "提炼 · 2026-06-26-due-diligence-raw.md#L1", updatedAtMs: 3 },
      { id: "b", title: "Bridge Loan 风险复盘", updatedAtMs: 2 },
      { id: "c", title: "", updatedAtMs: 1 },
    ],
    "b",
    "未命名对话",
  );
  const ids = (q: string) => filterConversationMenuItems(items, q).map((i) => i.id);
  assert.deepEqual(ids(""), ["a", "b", "c"], "an empty query keeps everything");
  assert.deepEqual(ids("   "), ["a", "b", "c"]);
  assert.deepEqual(ids("提炼"), ["a"]);
  assert.deepEqual(ids("bridge 复盘"), ["b"], "every term must match, in any order");
  assert.deepEqual(ids("ＢＲＩＤＧＥ"), ["b"], "full-width and case fold");
  assert.deepEqual(ids("未命名"), ["c"], "an untitled row matches its shown label");
  assert.deepEqual(ids("bridge diligence"), []);
});

test("a feed re-render keeps a scrolled-up reader in place and follows new messages", () => {
  const base = { scrollHeight: 2000, clientHeight: 400, prevFirstId: "m1", nextFirstId: "m1", prevLength: 6, nextLength: 6 };
  assert.equal(feedScrollAfterRender({ ...base, scrollTop: 300 }), "keep", "same content, scrolled up");
  assert.equal(feedScrollAfterRender({ ...base, scrollTop: 1580 }), "bottom", "already at the end");
  assert.equal(feedScrollAfterRender({ ...base, scrollTop: 300, nextLength: 7 }), "bottom", "a new message arrived");
  assert.equal(feedScrollAfterRender({ ...base, scrollTop: 300, nextFirstId: "x1" }), "bottom", "another conversation");
  assert.equal(feedScrollAfterRender({ ...base, scrollTop: 300, nextLength: 5 }), "keep", "a message replaced or removed");
});
