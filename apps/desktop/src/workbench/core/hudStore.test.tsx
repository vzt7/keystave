import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { useHudStore } from "../ui/useHudStore.ts";
import { hudStore } from "./hudStore.ts";
import { previewSnapshot } from "./ipcSnapshots.ts";
import { callIpc } from "./ipc.ts";
import { wb } from "./state.ts";
import type { RuntimeSnapshot } from "./types.ts";

afterEach(() => {
  cleanup();
  delete (window as { __TAURI__?: unknown }).__TAURI__;
});

function snapshotWith(mutationIds: string[], frame: number): RuntimeSnapshot {
  return {
    active_project_id: "proj-a",
    projects: [],
    vault_files: [],
    entity_names: [],
    overview: {
      recent_mutations: mutationIds.map((mutation_id) => ({ mutation_id, undone: false })),
      what_if_details: [],
    },
    scene: { nodes: [], edges: [] },
    latest_frame: { frame },
  } as unknown as RuntimeSnapshot;
}

test("a snapshot poll that changes only latest_frame renders nothing", async () => {
  let reply = snapshotWith(["m1"], 1);
  (window as { __TAURI__?: unknown }).__TAURI__ = {
    core: { invoke: async () => ({ snapshot: reply }) },
  };

  let renders = 0;
  function Probe() {
    useHudStore((state) => state.snapshot);
    renders += 1;
    return null;
  }
  render(<Probe />);
  expect(renders).toBe(1);

  await act(() => callIpc("snapshot_state"));
  expect(renders).toBe(2);
  expect(hudStore.getState().snapshot).toEqual(reply);

  reply = snapshotWith(["m1"], 2);
  await act(() => callIpc("snapshot_state"));
  expect(renders).toBe(2);
  // Legacy code still receives the new frame through `wb.SNAP`; the store's copy never sees it.
  expect(wb.SNAP?.latest_frame).toEqual({ frame: 2 });
  expect(hudStore.getState().snapshot?.latest_frame).toEqual({ frame: 1 });

  reply = snapshotWith(["m2", "m1"], 3);
  await act(() => callIpc("snapshot_state"));
  expect(renders).toBe(3);
});

test("previewSnapshot replaces the stored snapshot instead of mutating it", () => {
  wb.SNAP = snapshotWith(["m1"], 1);
  hudStore.getState().setSnapshot(wb.SNAP);
  const before = hudStore.getState().snapshot;
  previewSnapshot({ active_theme_id: "sky" });
  expect(wb.SNAP.active_theme_id).toBe("sky");
  const after = hudStore.getState().snapshot;
  expect(after).not.toBe(before);
  expect(after?.active_theme_id).toBe("sky");
  expect(before?.active_theme_id).toBeUndefined();
});
