import { afterEach, expect, expectTypeOf, test, vi } from "vitest";
import { callIpcResult } from "./ipc.ts";
import type { WorkbenchIpcPayloadMap, WorkbenchIpcResultMap } from "./ipcContracts.ts";
import { wb } from "./state.ts";
import type { WorkbenchRevisions } from "./types.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

test("only command-specific input shapes, including supported legacy spellings, typecheck", () => {
  type Invalidate = WorkbenchIpcPayloadMap["invalidate_node"];
  expectTypeOf<{ case_id: string; node_id: string }>().toExtend<Invalidate>();
  expectTypeOf<{ case_id: string; target_node_id: string }>().toExtend<Invalidate>();
  expectTypeOf<{ case_id: string }>().not.toExtend<Invalidate>();
  expectTypeOf<{ case_id: string; node_id: string; target_node_id: string }>().not.toExtend<Invalidate>();
  expectTypeOf<{ from_rel_path: string; to_dir: string }>().toExtend<WorkbenchIpcPayloadMap["move_source_entry"]>();
  expectTypeOf<{}>().not.toExtend<WorkbenchIpcPayloadMap["discard_what_if_branch"]>();
  expectTypeOf<{}>().not.toExtend<WorkbenchIpcPayloadMap["semantic_recall_set_api_key"]>();
  expectTypeOf<WorkbenchIpcResultMap["import_external_paths_to_source_dir"]>().toEqualTypeOf<{ imported_count: number }>();
});

test("reading just the host counters never installs them as a snapshot or acknowledges them", async () => {
  const before = wb.SNAP;
  const baseline = wb.lastSyncedRevisions;
  const counters = { scene: 10, files: 3, mutations: 4, config: 1, tray: 2 };
  const invoke = vi.fn().mockResolvedValue(counters);
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  const reply = await callIpcResult("snapshot_revisions");
  expectTypeOf(reply.result).toEqualTypeOf<WorkbenchRevisions | null>();
  expect(reply.result).toEqual(counters);
  expect(reply.snapshot).toBe(before);
  expect(wb.SNAP).toBe(before);
  expect(wb.lastSyncedRevisions).toBe(baseline);
  expect(invoke).toHaveBeenCalledExactlyOnceWith("snapshot_revisions", {});
});
