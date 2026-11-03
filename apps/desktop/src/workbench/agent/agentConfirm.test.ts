import assert from "node:assert/strict";
import test from "node:test";
import { summarizeToolCall } from "./agentConfirm.ts";

test("a confirmation names the operation, its target and what would change", () => {
  const edit = summarizeToolCall(
    "keystave_edit_document",
    { path: "cases/w.md", old_text: "终止谈判", new_text: "暂停谈判" },
    "main",
  );
  assert.match(edit.title, /cases\/w\.md/);
  assert.equal(edit.detail, "- 终止谈判\n+ 暂停谈判");

  const discard = summarizeToolCall("keystave_manage_what_if", { action: "discard" }, "what-if/a");
  assert.match(discard.title, /what-if\/a/, "defaults to the active branch");

  const upsert = summarizeToolCall(
    "keystave_upsert",
    { nodes: [{ id: "#n-1", node_type: "note", content: "补充" }] },
    "what-if/a",
  );
  assert.match(upsert.title, /what-if\/a/);
  assert.equal(upsert.detail, "+ [note] #n-1 补充");

  const plugin = summarizeToolCall("audit_causal_risk", { node_id: "n-1" }, "main");
  assert.match(plugin.title, /audit_causal_risk/);
  assert.match(plugin.detail, /n-1/);
});
