import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { ENTITY_AVATAR_PRESET_SEEDS, ENTITY_AVATAR_STYLES } from "../../entityAvatar.ts";
import { dialogStore } from "../core/dialogStore.ts";
import { hudStore } from "../core/hudStore.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import {
  ENTITY_AVATAR_STORAGE_KEY,
  resetEntityAvatarStoreForTest,
} from "../sidebar/entityAvatarStore.ts";
import { resetSidebarStoreForTest } from "../sidebar/sidebarStore.ts";
import { EntityAvatarPickerDialog } from "./EntityAvatarPickerDialog.tsx";
import { SidebarEntitiesIsland } from "./SidebarEntitiesIsland.tsx";

interface RecordedIpc {
  command: string;
  payload: Record<string, unknown>;
}

let calls: RecordedIpc[] = [];

function expectValidSvgDataUri(src: string | null | undefined): string {
  expect(src).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
  const decoded = decodeURIComponent(src!.slice("data:image/svg+xml;charset=utf-8,".length));
  const openTag = decoded.match(/^<svg\b([^>]*)>/)?.[1] ?? "";
  expect(openTag.length).toBeGreaterThan(0);
  const attrNames = [...openTag.matchAll(/\s([a-zA-Z_:][\w:.-]*)=/g)].map((m) => m[1]);
  // Strict XML forbids duplicate attributes (regression guard for broken `<img src="data:image/svg+xml">` avatars)
  expect(new Set(attrNames).size).toBe(attrNames.length);
  expect(attrNames).toContain("width");
  expect(attrNames).toContain("height");
  expect(attrNames).toContain("xmlns");
  return decoded;
}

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
  resetEntityAvatarStoreForTest();
  dialogStore.getState().closeAll();
  window.localStorage.removeItem(ENTITY_AVATAR_STORAGE_KEY);

  document.body.innerHTML = `
    <div id="ks-react-portal"></div>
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
  resetEntityAvatarStoreForTest();
  dialogStore.getState().closeAll();
  window.localStorage.removeItem(ENTITY_AVATAR_STORAGE_KEY);
});

test("SidebarEntitiesIsland renders strict-XML DiceBear Gaze avatars, toggles highlight, and preserves DOM nodes", async () => {
  const snap1 = makeSnapshot(["Elena", "Marcus"], null);
  wb.SNAP = snap1;
  hudStore.getState().setSnapshot(snap1);

  render(<SidebarEntitiesIsland />);

  expect(document.getElementById("sidebar-entity-count-pill")?.textContent).toBe("2");
  expect(document.getElementById("clear-entity-filter-btn")?.style.display).toBe("none");

  const elenaCardBefore = document.querySelector<HTMLElement>('.entity-chip[data-entity="Elena"]')!;
  expect(elenaCardBefore).not.toBeNull();
  expect(elenaCardBefore.dataset.refCount).toBe("2");
  expect(elenaCardBefore.querySelector(".entity-chip-sub")?.textContent).toBe("2 篇文档，1 有效，1 已失效");
  const avatarImg = elenaCardBefore.querySelector<HTMLImageElement>("img.ks-entity-avatar-svg");
  expectValidSvgDataUri(avatarImg?.getAttribute("src"));

  // Clicking Elena toggles optimistic active highlight and dispatches highlight_entity_thread
  fireEvent.click(elenaCardBefore);
  expect(elenaCardBefore.classList.contains("active")).toBe(true);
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
  const elenaCardAfter = document.querySelector<HTMLElement>('.entity-chip[data-entity="Elena"]')!;
  expect(elenaCardAfter).toBe(elenaCardBefore);
  expect(elenaCardAfter.classList.contains("active")).toBe(true);

  // Clicking Clear Entity Filter dispatches highlight_entity_thread(null)
  fireEvent.click(document.getElementById("clear-entity-filter-btn")!);
  await waitFor(() => {
    expect(
      calls.some(
        (c) => c.command === "highlight_entity_thread" && c.payload.entity_name === null,
      ),
    ).toBe(true);
  });
  expect(elenaCardAfter.classList.contains("active")).toBe(false);
});

test("EntityAvatarPickerDialog lets users switch to built-in library avatars, persists per project, and resets to default", async () => {
  const snap = makeSnapshot(["Elena", "Marcus"], null);
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);

  render(
    <>
      <SidebarEntitiesIsland />
      <EntityAvatarPickerDialog />
    </>,
  );

  const elenaCard = document.querySelector<HTMLElement>('.entity-chip[data-entity="Elena"]')!;
  const avatarTrigger = elenaCard.querySelector<HTMLButtonElement>(
    '[data-entity-avatar-trigger="Elena"]',
  )!;
  const initialSrc = elenaCard
    .querySelector<HTMLImageElement>("img.ks-entity-avatar-svg")
    ?.getAttribute("src");

  // Clicking avatar trigger opens picker WITHOUT dispatching highlight_entity_thread
  fireEvent.click(avatarTrigger);
  expect(calls.some((c) => c.command === "highlight_entity_thread")).toBe(false);

  const modal = await waitFor(() => {
    const el = document.getElementById("ks-entity-avatar-modal");
    expect(el).not.toBeNull();
    return el!;
  });

  // Strictly built-in avatars only: no file upload or external URL inputs
  expect(modal.querySelectorAll('input[type="file"], input[type="url"], input[type="text"]').length).toBe(0);
  expect(modal.querySelectorAll("[data-avatar-style-tab]").length).toBe(ENTITY_AVATAR_STYLES.length);
  expect(modal.querySelectorAll(".ks-avatar-tile").length).toBe(1 + ENTITY_AVATAR_PRESET_SEEDS.length);

  // Switch built-in style tab to `planets` and pick `ks-preset-03`
  const planetsTab = modal.querySelector<HTMLButtonElement>('[data-avatar-style-tab="planets"]')!;
  fireEvent.click(planetsTab);
  const presetBtn = modal.querySelector<HTMLButtonElement>(
    `[data-avatar-option-style="planets"][data-avatar-option-seed="${ENTITY_AVATAR_PRESET_SEEDS[2]}"]`,
  )!;
  expect(presetBtn).not.toBeNull();
  fireEvent.click(presetBtn);
  expect(presetBtn.getAttribute("aria-checked")).toBe("true");

  // Apply selection
  fireEvent.click(document.getElementById("apply-entity-avatar-btn")!);
  await waitFor(() => {
    expect(document.getElementById("ks-entity-avatar-modal")).toBeNull();
  });

  // Sidebar chip avatar updates reactively and persists in localStorage
  const updatedImg = elenaCard.querySelector<HTMLImageElement>("img.ks-entity-avatar-svg")!;
  expect(updatedImg.dataset.avatarStyle).toBe("dicebear-planets");
  expect(updatedImg.dataset.entitySeed).toBe(ENTITY_AVATAR_PRESET_SEEDS[2]);
  expect(updatedImg.getAttribute("src")).not.toBe(initialSrc);
  expectValidSvgDataUri(updatedImg.getAttribute("src"));

  const stored = JSON.parse(window.localStorage.getItem(ENTITY_AVATAR_STORAGE_KEY) || "{}") as Record<
    string,
    Record<string, { styleId: string; presetSeed: string | null }>
  >;
  expect(stored["ent-proj"]?.Elena).toEqual({
    styleId: "planets",
    presetSeed: ENTITY_AVATAR_PRESET_SEEDS[2],
  });

  // Reopen via hover edit button and reset to default
  const editBtn = elenaCard.querySelector<HTMLButtonElement>('[data-entity-avatar-edit="Elena"]')!;
  fireEvent.click(editBtn);
  await waitFor(() => {
    expect(document.getElementById("ks-entity-avatar-modal")).not.toBeNull();
  });
  const resetBtn = document.getElementById("reset-entity-avatar-btn") as HTMLButtonElement;
  expect(resetBtn.disabled).toBe(false);
  fireEvent.click(resetBtn);

  await waitFor(() => {
    expect(document.getElementById("ks-entity-avatar-modal")).toBeNull();
  });
  const resetImg = elenaCard.querySelector<HTMLImageElement>("img.ks-entity-avatar-svg")!;
  expect(resetImg.dataset.avatarStyle).toBe("dicebear-gaze");
  expect(resetImg.dataset.entitySeed).toBe("Elena");
  expect(resetImg.getAttribute("src")).toBe(initialSrc);
  expect(window.localStorage.getItem(ENTITY_AVATAR_STORAGE_KEY)).toBeNull();
});

test("SidebarEntitiesIsland previews entity spotlight on hover in canvas mode only and clears on leave/click", async () => {
  const snap = makeSnapshot(["Elena", "Marcus"], null);
  wb.SNAP = snap;
  wb.activeStageMode = "canvas";
  wb.hoveredEntityName = null;
  hudStore.getState().setSnapshot(snap);

  render(<SidebarEntitiesIsland />);

  const elenaCard = document.querySelector<HTMLElement>('.entity-chip[data-entity="Elena"]')!;
  const marcusCard = document.querySelector<HTMLElement>('.entity-chip[data-entity="Marcus"]')!;

  // Hovering Elena sets transient hover preview without calling highlight_entity_thread
  fireEvent.mouseEnter(elenaCard);
  expect(wb.hoveredEntityName).toBe("Elena");
  expect(calls.some((c) => c.command === "highlight_entity_thread")).toBe(false);

  // Moving to Marcus switches transient preview; leaving clears it
  fireEvent.mouseEnter(marcusCard);
  expect(wb.hoveredEntityName).toBe("Marcus");
  fireEvent.mouseLeave(marcusCard);
  expect(wb.hoveredEntityName).toBeNull();

  // In full-stage chat (`preview`) mode, hovering never sets canvas spotlight preview
  wb.activeStageMode = "preview";
  fireEvent.mouseEnter(elenaCard);
  expect(wb.hoveredEntityName).toBeNull();

  // Clicking in canvas mode clears hover preview and locks highlight_entity_thread
  wb.activeStageMode = "canvas";
  fireEvent.mouseEnter(elenaCard);
  expect(wb.hoveredEntityName).toBe("Elena");
  fireEvent.click(elenaCard);
  expect(wb.hoveredEntityName).toBeNull();
  await waitFor(() => {
    expect(
      calls.some(
        (c) => c.command === "highlight_entity_thread" && c.payload.entity_name === "Elena",
      ),
    ).toBe(true);
  });
});

test("document switches reuse entity counts while new ribbons and nodes refresh them", () => {
  const snap = makeSnapshot(["Elena"]);
  let reads = 0;
  const first = snap.scene.nodes[0]!;
  const content = first.content;
  Object.defineProperty(first, "content", { get: () => { reads++; return content; } });
  hudStore.getState().setSnapshot(snap);
  render(<SidebarEntitiesIsland />);
  const count = () => document.querySelector<HTMLElement>('.entity-chip[data-entity="Elena"]')?.dataset.refCount;
  expect(count()).toBe("2");
  const initialReads = reads;
  expect(initialReads).toBeGreaterThan(0);

  const next = { ...snap, active_file_path: "cases/case-2.md", entity_names: ["Elena"] };
  act(() => hudStore.getState().setSnapshot(next));
  expect(reads).toBe(initialReads);
  expect(count()).toBe("2");

  const scene = { ...next.scene, entity_ribbons: {
    Elena: { entity_name: "Elena", node_ids: ["#n-3"] },
  } } as RuntimeSnapshot["scene"];
  act(() => hudStore.getState().setSnapshot({ ...next, scene }));
  expect(count()).toBe("3");
  act(() => hudStore.getState().setSnapshot({
    ...next, scene: { ...scene, nodes: scene.nodes.slice(1) },
  }));
  expect(count()).toBe("2");
});

test("SidebarEntitiesIsland counts entity_ribbons nodes whose leading @entity was stripped from content", () => {
  const snap = makeSnapshot(["Elena"], null);
  snap.scene.nodes = [
    {
      node_id: "#n-10",
      case_id: "case-1",
      branch_id: "main",
      status: "active",
      content: "Completed review without repeating entity name in body",
    },
    {
      node_id: "#n-11",
      case_id: "case-2",
      branch_id: "main",
      status: "falsified",
      content: "Superseded plan without repeating entity name in body",
    },
  ] as any;
  (snap.scene as any).entity_ribbons = {
    Elena: { entity_name: "Elena", node_ids: ["#n-10", "#n-11"] },
  };
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);

  render(<SidebarEntitiesIsland />);

  const elenaCard = document.querySelector<HTMLElement>('.entity-chip[data-entity="Elena"]')!;
  expect(elenaCard.dataset.refCount).toBe("2");
  expect(elenaCard.textContent).toContain("2 篇文档，1 有效，1 已失效");
});

test("SidebarEntitiesIsland syncs floating #ks-entity-filter-pill and #ribbon-entity-filter-dot across tabs", async () => {
  document.body.innerHTML += `
    <div class="ribbon-icon" id="ribbon-entities-btn" data-sidebar-tab="entities">
      <span class="ribbon-entity-filter-dot" id="ribbon-entity-filter-dot" hidden aria-hidden="true"></span>
    </div>
    <div class="ks-entity-filter-pill" id="ks-entity-filter-pill" data-react-island="canvas-entity-filter" hidden></div>
  `;

  const snap = makeSnapshot(["Elena", "Marcus"], null);
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);

  render(<SidebarEntitiesIsland />);

  const pillHost = document.getElementById("ks-entity-filter-pill")!;
  const ribbonDot = document.getElementById("ribbon-entity-filter-dot")!;
  const ribbonBtn = document.getElementById("ribbon-entities-btn")!;

  expect(pillHost.hidden).toBe(true);
  expect(pillHost.getAttribute("data-open")).toBeNull();
  expect(ribbonDot.hidden).toBe(true);
  expect(ribbonBtn.dataset.entityFilterActive).toBeUndefined();

  // Selecting Elena surfaces the floating canvas pill and lights the ribbon indicator dot
  const elenaCard = document.querySelector<HTMLElement>('.entity-chip[data-entity="Elena"]')!;
  fireEvent.click(elenaCard);

  expect(pillHost.hidden).toBe(false);
  expect(pillHost.getAttribute("data-open")).toBe("true");
  expect(pillHost.dataset.entity).toBe("Elena");
  expect(pillHost.querySelector(".ks-entity-filter-name")?.textContent).toBe("@Elena");
  expect(pillHost.querySelector(".ks-entity-filter-count")?.textContent).toBe("2");
  expectValidSvgDataUri(
    pillHost.querySelector<HTMLImageElement>("img.ks-entity-avatar-svg")?.getAttribute("src"),
  );
  expect(ribbonDot.hidden).toBe(false);
  expect(ribbonBtn.dataset.entityFilterActive).toBe("true");

  // Clearing via the floating pill's close button resets both indicators and dispatches IPC
  const clearBtn = document.getElementById("ks-entity-filter-clear-btn")!;
  fireEvent.click(clearBtn);

  expect(pillHost.hidden).toBe(true);
  expect(pillHost.getAttribute("data-open")).toBeNull();
  expect(ribbonDot.hidden).toBe(true);
  expect(ribbonBtn.dataset.entityFilterActive).toBeUndefined();
  expect(elenaCard.classList.contains("active")).toBe(false);
  await waitFor(() => {
    expect(
      calls.some(
        (c) => c.command === "highlight_entity_thread" && c.payload.entity_name === null,
      ),
    ).toBe(true);
  });
});
