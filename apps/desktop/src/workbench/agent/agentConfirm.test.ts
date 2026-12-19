import assert from "node:assert/strict";
import test from "node:test";
import { summarizeToolCall } from "./agentConfirm.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";

test("a sandbox deletion displays only the matching branch's step, never its mainline twin", () => {
  const previous = wb.SNAP;
  const args = { action: "delete_step", branch_id: "what-if/b", node_id: "n" };
  try {
    wb.SNAP = {
      active_branch_id: "main", vault_files: [],
      scene: { nodes: [
        { node_id: "n", branch_id: "main", content: "main text" },
        { node_id: "n", branch_id: "what-if/b", content: "sandbox text" },
      ] },
    } as unknown as RuntimeSnapshot;
    const summary = summarizeToolCall("keystave_manage_what_if", args, "main");
    assert.match(summary.detail, /sandbox text/);
    const hidden = summarizeToolCall("keystave_manage_what_if", { ...args, branch_id: "what-if/c" }, "main");
    assert.doesNotMatch(hidden.detail, /main text|sandbox text/);
  } finally {
    wb.SNAP = previous;
  }
});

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

  const scoped = summarizeToolCall("keystave_upsert", {
    case_id: "review", branch_id: "what-if/ignored",
    nodes: [{ kind: "note", content: "A", causes: ["d"], sources: ["sources/a.md#L2"] }],
  }, "main");
  assert.match(scoped.title, /review/);
  assert.doesNotMatch(scoped.title, /ignored/);
  assert.match(scoped.detail, /causes.*"d"/);
  assert.match(scoped.detail, /sources\/a.md#L2/);

  const plugin = summarizeToolCall("audit_causal_risk", { node_id: "n-1" }, "main");
  assert.match(plugin.title, /audit_causal_risk/);
  assert.match(plugin.detail, /n-1/);
});
