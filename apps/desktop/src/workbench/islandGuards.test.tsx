// Document-wide legacy walkers must leave React-owned DOM alone (docs/standards/frontend-and-canvas.md §4 rule 2).
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { hudStore } from "./core/hudStore.ts";
import { I18N } from "./core/i18n.ts";
import { closeAllKsModals, isModalOpen, wireModalBackdrops } from "./core/modals.ts";
import { wb } from "./core/state.ts";
import { wireGlobalShortcuts } from "./globalInput.ts";
import { applyLanguage } from "./language.ts";
import { initCustomSelectsAndMenuHoverTransitions } from "./toolbar/customSelect.ts";

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

/** Renders `children` through React into a `data-react-island` container appended to the body. */
function renderIsland(children: React.ReactNode): HTMLElement {
  const island = document.createElement("div");
  island.dataset.reactIsland = "test";
  document.body.append(island);
  render(<>{children}</>, { container: island });
  return island;
}

test("applyLanguage translates legacy [data-i18n] nodes only and records lang in the store", () => {
  const legacy = document.createElement("span");
  legacy.dataset.i18n = "top.undo";
  legacy.textContent = "legacy";
  document.body.append(legacy);
  const island = renderIsland(<span data-i18n="top.undo">react</span>);

  applyLanguage("en");

  expect(legacy.textContent).toBe(I18N.en["top.undo"]);
  expect(island.querySelector("span")?.textContent).toBe("react");
  expect(hudStore.getState().lang).toBe("en");
});

test("custom select upgrade skips selects inside an island", () => {
  const legacy = document.createElement("select");
  legacy.id = "project-select";
  legacy.innerHTML = "<option>A</option>";
  document.body.append(legacy);
  const island = renderIsland(
    <select id="lang-select" defaultValue="zh">
      <option value="zh">zh</option>
    </select>,
  );

  initCustomSelectsAndMenuHoverTransitions();

  expect(document.querySelector('.ks-custom-select[data-select-for="project-select"]')).not.toBeNull();
  expect(island.querySelector(".ks-custom-select")).toBeNull();
  expect(document.querySelector('[data-select-for="lang-select"]')).toBeNull();
});

test("modal backdrop wiring and close-all skip island backdrops", () => {
  const legacy = document.createElement("div");
  legacy.className = "ks-modal-backdrop open";
  document.body.append(legacy);
  const island = renderIsland(<div className="ks-modal-backdrop open" />);
  const islandBackdrop = island.querySelector<HTMLElement>(".ks-modal-backdrop");

  wireModalBackdrops();
  fireEvent.click(islandBackdrop as HTMLElement);
  expect(islandBackdrop?.classList.contains("open")).toBe(true);

  expect(closeAllKsModals()).toBe(true);
  expect(legacy.classList.contains("open")).toBe(false);
  expect(islandBackdrop?.classList.contains("open")).toBe(true);
});

test("SidebarMutationsIsland renders local change date-time and MingCute operation icons reactively", async () => {
  const { act } = await import("@testing-library/react");
  const { formatMutationDateTime } = await import("../lib/localDate.ts");
  const { hudStore } = await import("./core/hudStore.ts");
  const { wb } = await import("./core/state.ts");
  const { SidebarMutationsIsland } = await import("./ui/SidebarMutationsIsland.tsx");

  const panelHost = document.createElement("section");
  panelHost.id = "sidebar-panel-mutations";
  panelHost.dataset.tabPanel = "mutations";
  panelHost.dataset.reactIsland = "sidebar-mutations";
  document.body.append(panelHost);

  const prevSnap = wb.SNAP;
  const prevLang = wb.currentLang;
  try {
    wb.currentLang = "zh";
    hudStore.getState().setLang("zh");
    const snap = {
      active_project_id: "proj-test",
      projects: [],
      active_dimension: "2d",
      active_theme_id: "studio",
      active_branch_id: "main",
      show_what_if_overlay: false,
      scrubber_timestamp: null,
      highlighted_entity: null,
      active_file_path: "cases/2026-q4.md",
      active_file_content: "",
      vault_files: [{ rel_path: "cases/2026-q4.md", id: "2026-q4", title: "Q4 Review", kind: "case" }],
      entity_names: [],
      overview: {
        total_cases: 1,
        active_nodes: 1,
        falsified_nodes: 0,
        stale_nodes: 0,
        total_edges: 0,
        total_principles: 0,
        branches: ["main"],
        recent_mutations: [
          {
            mutation_id: "mut-dt-1",
            case_id: "2026-q4",
            file_path: "cases/2026-q4.md",
            source_channel: "editor-cm6",
            summary: "Save markdown cases/2026-q4.md",
            undone: false,
            created_at: "2026-11-13 07:21:32",
          },
          {
            mutation_id: "mut-inv-2",
            case_id: "2026-q4",
            file_path: "cases/2026-q4.md",
            source_channel: "mcp",
            summary: "Invalidated #f-101 (@2026-11-12) with 1 stale downstream node(s)",
            undone: false,
            created_at: "2026-11-13 07:22:10",
          },
          {
            mutation_id: "mut-ext-3",
            case_id: "2026-q4",
            file_path: "cases/2026-q4.md",
            source_channel: "source-distiller",
            summary: "Upserted 1 node(s) into 2026-q4",
            undone: false,
            created_at: "2026-11-13 07:23:05",
          },
        ],
      },
      latest_frame: {
        frame_time_micros: 0,
        node_count: 1,
        edge_count: 0,
        active_visible_nodes_at_scrubber: 1,
        restored_falsified_nodes_at_scrubber: 0,
      },
      scene: { nodes: [], edges: [] },
    };
    wb.SNAP = snap as unknown as typeof wb.SNAP;
    hudStore.getState().setSnapshot(snap as unknown as NonNullable<typeof wb.SNAP>);

    render(<SidebarMutationsIsland />);
    const mutList = document.getElementById("sidebar-mutation-list")!;

    const card = mutList.querySelector<HTMLElement>('.mutation-card[data-mut-id="mut-dt-1"]');
    expect(card).not.toBeNull();
    expect(card?.getAttribute("data-mut-op")).toBe("edit");
    expect(card?.querySelector(".mut-op-icon")?.getAttribute("aria-label")).toBe("编辑文档");
    expect(card?.querySelector('.mut-op-icon svg[data-mgc="mgc_edit_2_line"]')).not.toBeNull();
    const timeEl = card?.querySelector<HTMLElement>(".mut-time");
    expect(timeEl?.textContent).toBe(formatMutationDateTime("2026-11-13 07:21:32"));
    expect(timeEl?.getAttribute("datetime")).toBe("2026-11-13 07:21:32");
    expect(card?.querySelector(".mut-channel")?.textContent).toBe("editor-cm6");

    const invCard = mutList.querySelector<HTMLElement>('.mutation-card[data-mut-id="mut-inv-2"]');
    expect(invCard?.getAttribute("data-mut-op")).toBe("invalidate");
    expect(invCard?.querySelector('.mut-op-icon svg[data-mgc="mgc_alert_octagon_line"]')).not.toBeNull();
    expect(invCard?.querySelector(".mut-op-icon")?.getAttribute("title")).toBe("证伪节点");

    const extCard = mutList.querySelector<HTMLElement>('.mutation-card[data-mut-id="mut-ext-3"]');
    expect(extCard?.getAttribute("data-mut-op")).toBe("extract");
    expect(extCard?.querySelector('.mut-op-icon svg[data-mgc="mgc_sparkles_2_line"]')).not.toBeNull();
    expect(extCard?.querySelector(".mut-op-icon")?.getAttribute("title")).toBe("来源提炼");

    act(() => {
      wb.currentLang = "en";
      hudStore.getState().setLang("en");
    });
    expect(
      mutList
        .querySelector<HTMLElement>('.mutation-card[data-mut-id="mut-dt-1"] .mut-op-icon')
        ?.getAttribute("title"),
    ).toBe("Edit Document");
  } finally {
    wb.currentLang = prevLang;
    hudStore.getState().setLang(prevLang);
    wb.SNAP = prevSnap;
  }
});

test("isModalOpen detects legacy, pending-confirm, and React Base UI dialogs", () => {
  const prevConfirmOpen = wb.actionConfirmModalState.isOpen;
  try {
    wb.actionConfirmModalState = { ...wb.actionConfirmModalState, isOpen: false };
    expect(isModalOpen()).toBe(false);

    wb.actionConfirmModalState = { ...wb.actionConfirmModalState, isOpen: true };
    expect(isModalOpen()).toBe(true);
    wb.actionConfirmModalState = { ...wb.actionConfirmModalState, isOpen: false };

    const legacyBackdrop = document.createElement("div");
    legacyBackdrop.className = "ks-modal-backdrop open";
    document.body.append(legacyBackdrop);
    expect(isModalOpen()).toBe(true);
    legacyBackdrop.classList.remove("open");
    expect(isModalOpen()).toBe(false);

    const portal = document.createElement("div");
    portal.id = "ks-react-portal";
    const closedPopup = document.createElement("div");
    closedPopup.dataset.slot = "dialog-content";
    closedPopup.setAttribute("data-closed", "");
    portal.append(closedPopup);
    document.body.append(portal);
    expect(isModalOpen()).toBe(false);

    const openPopup = document.createElement("div");
    openPopup.dataset.slot = "dialog-content";
    portal.append(openPopup);
    expect(isModalOpen()).toBe(true);
  } finally {
    wb.actionConfirmModalState = { ...wb.actionConfirmModalState, isOpen: prevConfirmOpen };
  }
});

test("wireGlobalShortcuts blocks non-Esc shortcuts while a legacy or React dialog is open", () => {
  const prevPluginHost = wb.pluginHost;
  const prevStageMode = wb.activeStageMode;
  const prevConfirmOpen = wb.actionConfirmModalState.isOpen;
  let pluginShortcutCalls = 0;

  wb.pluginHost = {
    matchAndExecuteShortcut: () => {
      pluginShortcutCalls += 1;
      return true;
    },
  } as unknown as typeof wb.pluginHost;
  wb.activeStageMode = "canvas";
  wb.actionConfirmModalState = { ...wb.actionConfirmModalState, isOpen: false };

  wireGlobalShortcuts();

  try {
    const legacyModal = document.createElement("div");
    legacyModal.className = "ks-modal-backdrop open";
    document.body.append(legacyModal);

    for (const key of ["k", "j", "\\", "0"]) {
      const ev = new KeyboardEvent("keydown", {
        key,
        metaKey: true,
        bubbles: true,
        cancelable: true,
      });
      window.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(false);
    }
    expect(pluginShortcutCalls).toBe(0);
    expect(wb.activeStageMode).toBe("canvas");

    const escEv = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(escEv);
    expect(legacyModal.classList.contains("open")).toBe(false);

    const portal = document.createElement("div");
    portal.id = "ks-react-portal";
    const reactDialog = document.createElement("div");
    reactDialog.dataset.slot = "dialog-content";
    portal.append(reactDialog);
    document.body.append(portal);

    const blockedReactKey = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(blockedReactKey);
    expect(blockedReactKey.defaultPrevented).toBe(false);
    expect(pluginShortcutCalls).toBe(0);

    reactDialog.remove();
    const allowedKey = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(allowedKey);
    expect(allowedKey.defaultPrevented).toBe(true);
    expect(pluginShortcutCalls).toBe(1);
  } finally {
    wb.pluginHost = prevPluginHost;
    wb.activeStageMode = prevStageMode;
    wb.actionConfirmModalState = { ...wb.actionConfirmModalState, isOpen: prevConfirmOpen };
  }
});
