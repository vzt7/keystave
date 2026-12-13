import assert from "node:assert/strict";
import test from "node:test";
import { formatMutationDateTime } from "../../lib/localDate.ts";
import {
  classifyActivitySource,
  extractActivityFocusNodeId,
  filterActivityMutations,
  formatActivityTimestamp,
  resolveActivityChannelIcon,
  resolveActivityDocTier,
  summarizeActivityCounts,
  type ActivityMutationLike,
} from "./agentActivityModel.ts";

test("classifyActivitySource separates external MCP, built-in assistant, and local edits", () => {
  assert.deepEqual(classifyActivitySource("mcp:claude-code"), {
    kind: "external",
    clientName: "claude-code",
  });
  assert.deepEqual(classifyActivitySource("mcp-cc"), {
    kind: "external",
    clientName: "cc",
  });
  assert.deepEqual(classifyActivitySource("mcp:"), {
    kind: "external",
    clientName: "MCP",
  });
  assert.deepEqual(classifyActivitySource("mcp"), {
    kind: "external",
    clientName: "MCP",
  });

  for (const builtin of [
    "agent",
    "agent-assistant",
    "gui-agent-distill",
    "source-distiller",
    "gui-source-extract",
  ]) {
    assert.deepEqual(classifyActivitySource(builtin), {
      kind: "builtin",
      clientName: "",
    });
  }

  assert.deepEqual(classifyActivitySource("editor-cm6"), {
    kind: "local",
    clientName: "",
  });
  assert.deepEqual(classifyActivitySource("gui-cmd-k"), {
    kind: "local",
    clientName: "",
  });
});

test("resolveActivityDocTier detects sources, principles, and cases", () => {
  assert.equal(resolveActivityDocTier("sources/notes.md"), "source");
  assert.equal(resolveActivityDocTier("principles/core.md"), "principle");
  assert.equal(resolveActivityDocTier("cases/q2.md"), "case");
  assert.equal(resolveActivityDocTier("what-if/alt.md"), "case");
});

test("formatActivityTimestamp converts UTC timestamps to local HH:MM:SS for today and MM-DD HH:MM for earlier days", () => {
  assert.deepEqual(formatActivityTimestamp(""), { shortLabel: "LIVE", fullLabel: "" });
  assert.deepEqual(formatActivityTimestamp(null), { shortLabel: "LIVE", fullLabel: "" });

  const todayIso = "2026-04-10T08:15:30Z";
  const expectedLocal = formatMutationDateTime(todayIso);
  const [localYear, localMonth, localDay] = expectedLocal.slice(0, 10).split("-").map(Number);
  const sameLocalDay = new Date(localYear, localMonth - 1, localDay, 12, 0, 0);

  assert.deepEqual(formatActivityTimestamp(todayIso, sameLocalDay), {
    shortLabel: expectedLocal.slice(11, 19),
    fullLabel: expectedLocal,
  });

  const laterDay = new Date(localYear, localMonth - 1, localDay + 2, 12, 0, 0);
  assert.deepEqual(formatActivityTimestamp(todayIso, laterDay), {
    shortLabel: expectedLocal.slice(5, 16),
    fullLabel: expectedLocal,
  });

  assert.deepEqual(formatActivityTimestamp("2026-04-01", laterDay), {
    shortLabel: "2026-04-01",
    fullLabel: "2026-04-01",
  });
});

test("summarizeActivityCounts and filterActivityMutations partition external vs non-external writes", () => {
  const items: ActivityMutationLike[] = [
    {
      mutation_id: "m1",
      file_path: "cases/c1.md",
      source_channel: "mcp:cursor",
      summary: "Upsert #n1",
      created_at: "2026-04-10T10:00:00Z",
    },
    {
      mutation_id: "m2",
      file_path: "principles/core.md",
      source_channel: "agent-assistant",
      summary: "Distilled principle #p1",
      created_at: "2026-04-10T10:01:00Z",
    },
    {
      mutation_id: "m3",
      file_path: "sources/s1.md",
      source_channel: "editor-cm6",
      summary: "Edit s1.md",
      created_at: "2026-04-10T10:02:00Z",
    },
  ];

  assert.deepEqual(summarizeActivityCounts(items), {
    total: 3,
    external: 1,
    local: 2,
  });

  assert.deepEqual(
    filterActivityMutations(items, "all").map((m) => m.mutation_id),
    ["m1", "m2", "m3"],
  );
  assert.deepEqual(
    filterActivityMutations(items, "external").map((m) => m.mutation_id),
    ["m1"],
  );
  assert.deepEqual(
    filterActivityMutations(items, "local").map((m) => m.mutation_id),
    ["m2", "m3"],
  );
});

test("extractActivityFocusNodeId handles valid and missing inputs", () => {
  assert.equal(extractActivityFocusNodeId("Upsert #d-7 into cases/c1.md"), "d-7");
  assert.equal(extractActivityFocusNodeId("Edited sources/note.md"), "");
});

test("resolveActivityChannelIcon maps external MCP, built-in agent, editor, what-if, cmd-k, and fallback channels", () => {
  assert.equal(resolveActivityChannelIcon("mcp"), "plug");
  assert.equal(resolveActivityChannelIcon("mcp:claude-code"), "plug");
  assert.equal(resolveActivityChannelIcon("agent"), "robot");
  assert.equal(resolveActivityChannelIcon("agent-assistant"), "robot");
  assert.equal(resolveActivityChannelIcon("source-distiller"), "robot");
  assert.equal(resolveActivityChannelIcon("editor-cm6"), "fileText");
  assert.equal(resolveActivityChannelIcon("codemirror-live"), "fileText");
  assert.equal(resolveActivityChannelIcon("what-if:promote"), "gitBranch");
  assert.equal(resolveActivityChannelIcon("what-if:discard"), "gitBranch");
  assert.equal(resolveActivityChannelIcon("gui-cmd-k"), "slash");
  assert.equal(resolveActivityChannelIcon("ui"), "user");
  assert.equal(resolveActivityChannelIcon("hud-inspect"), "user");
});
