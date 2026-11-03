import assert from "node:assert/strict";
import test from "node:test";
import { branchSwitchNotice, buildFeedFromTranscript } from "./agentTranscriptFeed.ts";

const at = (h: number) => new Date(2026, 10, 3, h, 5, 9).getTime();

test("a restored transcript becomes user bubbles and one agent message per turn", () => {
  const feed = buildFeedFromTranscript([
    { role: "user", content: "风险在哪 <b>?", timestamp: at(9) },
    {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "先召回" },
        { type: "toolCall", id: "c1", name: "keystave_recall", arguments: { query: "风险" } },
      ],
      provider: "openai",
      model: "gpt-test",
      stopReason: "toolUse",
    },
    {
      role: "toolResult",
      toolCallId: "c1",
      toolName: "keystave_recall",
      content: [{ type: "text", text: "召回 3 个节点\n详情…" }],
    },
    {
      role: "assistant",
      content: [{ type: "text", text: "**#n-201** 已证伪" }],
      provider: "openai",
      model: "gpt-test",
      stopReason: "stop",
      timestamp: at(10),
    },
    { role: "user", content: [{ type: "text", text: "继续" }], timestamp: at(11) },
    {
      role: "assistant",
      content: [{ type: "text", text: "写到一半" }],
      stopReason: "error",
      errorMessage: "HTTP 500: boom",
    },
  ] as any[]);

  assert.deepEqual(feed.map((m) => m.role), ["user", "agent", "user", "agent"]);
  assert.equal(feed[0].htmlBody, "<p>风险在哪 &lt;b&gt;?</p>", "user text is escaped");
  assert.equal(feed[0].timestamp, "09:05:09");
  assert.equal(feed[1].markdownBody, "**#n-201** 已证伪");
  assert.equal(feed[1].thinkingText, "先召回");
  assert.deepEqual(feed[1].trace, [{ tool: "keystave_recall", detail: '{"query":"风险"}', result: "召回 3 个节点" }]);
  assert.equal(feed[1].traceSummary, "keystave_recall");
  assert.equal(feed[1].modelUsed, "gpt-test");
  assert.equal(feed[3].markdownBody, "写到一半");
  assert.equal(feed[3].errorText, "HTTP 500: boom");
  assert.equal(new Set(feed.map((m) => m.id)).size, feed.length, "ids are unique");
});

test("an aborted turn shows why, and a question without a reply stays alone", () => {
  const feed = buildFeedFromTranscript([
    { role: "user", content: "hi" },
    { role: "assistant", content: [], stopReason: "aborted" },
  ] as any[]);
  assert.deepEqual(feed.map((m) => m.role), ["user", "agent"]);
  assert.equal(feed[1].errorText, "aborted");
  assert.deepEqual(buildFeedFromTranscript([{ role: "user", content: "only" }] as any[]).length, 1);
});

test("a branch switch notice says which conversation continues", () => {
  const fork = branchSwitchNotice("main", "what-if/a<b>", true);
  assert.equal(fork.kind, "notice");
  assert.match(fork.htmlBody, /what-if\/a&lt;b&gt;/, "the branch name is escaped");
  assert.notEqual(fork.htmlBody, branchSwitchNotice("main", "what-if/a", false).htmlBody);
  assert.match(branchSwitchNotice("what-if/a", "main", false).htmlBody, /what-if\/a/);
});
