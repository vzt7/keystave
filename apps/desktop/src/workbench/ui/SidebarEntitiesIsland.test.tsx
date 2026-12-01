import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { hudStore } from "../core/hudStore.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { resetSidebarStoreForTest } from "../sidebar/sidebarStore.ts";
import { SidebarEntitiesIsland } from "./SidebarEntitiesIsland.tsx";

interface RecordedIpc {
  command: string;
  payload: Record<string, unknown>;
}

let calls: RecordedIpc[] = [];

function makeSnapshot(
  entityNames: string[],
  highlightedEntity: string | null = null,
): RuntimeSnapshot {
  return {
    active_project_id: "ent-proj",
    active_branch_id: "main",
    active_theme_id: "studio",
    active_dimension: "2d",
    active_file_path: "cases/case-1.md",
    active_file_content: "",
    highlighted_entity: highlightedEntity,
    projects: [],
    vault_files: [],
    entity_names: entityNames,
    overview: {
      total_cases: 1,
      active_nodes: 2,
      stale_nodes: 0,
      falsified_nodes: 1,
      total_edges: 0,
      total_principles: 0,
      branches: ["main"],
      recent_mutations: [],
    },
    scene: {
      nodes: [
        {
          node_id: "#n-1",
          case_id: "case-1",
          branch_id: "main",
          status: "active",
          content: "@Elena proposed caching",
        },
        {
          node_id: "#n-2",
          case_id: "case-2",
          branch_id: "main",
          status: "falsified",
          content: "@Elena revised the SLA",
        },
        {
          node_id: "#n-3",
          case_id: "case-1",
          branch_id: "main",
          status: "active",
          content: "@Marcus reviewed latency",
        },
      ],
      edges: [],
    },
  } as unknown as RuntimeSnapshot;
}

beforeEach(() => {
  calls = [];
  wb.currentLang = "zh";
  hudStore.getState().setLang("zh");
  resetSidebarStoreForTest();

  document.body.innerHTML = `
    <section class="sidebar-tab-panel sidebar-primary-entities" id="sidebar-panel-entities" data-tab-panel="entities" data-react-island="sidebar-entities"></section>
  `;

  (window as unknown as { __TAURI__?: unknown }).__TAURI__ = {
    core: {
      invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
        if (cmd === "dispatch_ipc") {
          calls.push({
            command: String(args.command ?? ""),
            payload: (args.payload ?? {}) as Record<string, unknown>,
          });
          return { snapshot_omitted: true, result: null, error: null };
        }
        return wb.SNAP;
      },
    },
  };
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
  wb.SNAP = null;
  resetSidebarStoreForTest();
});

test("SidebarEntitiesIsland renders keyed entity chips with DiceBear Gaze avatars, toggles highlight, and preserves DOM nodes", async () => {
  const snap1 = makeSnapshot(["Elena", "Marcus"], null);
  wb.SNAP = snap1;
  hudStore.getState().setSnapshot(snap1);

  render(<SidebarEntitiesIsland />);

  expect(document.getElementById("sidebar-entity-count-pill")?.textContent).toBe("2");
  expect(document.getElementById("clear-entity-filter-btn")?.style.display).toBe("none");

  const elenaBtnBefore = document.querySelector<HTMLButtonElement>('.entity-chip[data-entity="Elena"]')!;
  expect(elenaBtnBefore).not.toBeNull();
  expect(elenaBtnBefore.dataset.refCount).toBe("2");
  expect(elenaBtnBefore.querySelector(".entity-chip-sub")?.textContent).toBe("2 篇文档 · 1 有效 · 1 已失效");
  const avatarImg = elenaBtnBefore.querySelector<HTMLImageElement>("img.ks-entity-avatar-svg");
  expect(avatarImg?.getAttribute("src")).toMatch(/^data:image\/svg\+xml;utf8,/);

  // Clicking Elena toggles optimistic active highlight and dispatches highlight_entity_thread
  fireEvent.click(elenaBtnBefore);
  expect(elenaBtnBefore.classList.contains("active")).toBe(true);
  expect(document.getElementById("clear-entity-filter-btn")?.style.display).toBe("inline-flex");
  await waitFor(() => {
    expect(calls.some((c) => c.command === "highlight_entity_thread")).toBe(true);
  });
  expect(calls.find((c) => c.command === "highlight_entity_thread")?.payload).toMatchObject({
    entity_name: "Elena",
  });

  // Snapshot adds a third entity -> Elena keeps the exact same DOM node
  const snap2 = makeSnapshot(["Elena", "Marcus", "Sora"], "Elena");
  act(() => {
    wb.SNAP = snap2;
    hudStore.getState().setSnapshot(snap2);
  });
  expect(document.getElementById("sidebar-entity-count-pill")?.textContent).toBe("3");
  const elenaBtnAfter = document.querySelector<HTMLButtonElement>('.entity-chip[data-entity="Elena"]')!;
  expect(elenaBtnAfter).toBe(elenaBtnBefore);
  expect(elenaBtnAfter.classList.contains("active")).toBe(true);

  // Clicking Clear Entity Filter dispatches highlight_entity_thread(null)
  fireEvent.click(document.getElementById("clear-entity-filter-btn")!);
  await waitFor(() => {
    expect(
      calls.some(
        (c) => c.command === "highlight_entity_thread" && c.payload.entity_name === null,
      ),
    ).toBe(true);
  });
  expect(elenaBtnAfter.classList.contains("active")).toBe(false);
});
