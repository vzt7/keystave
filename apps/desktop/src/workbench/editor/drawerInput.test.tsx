// Input that reaches the right drawer from the editor and from body-level popovers: one key press
// acts once (docs/standards/frontend-and-canvas.md §4 rule 4), and clicks in popovers the drawer opened keep a
// `temporary` drawer open (docs/modules/workbench-and-editor.md §4).
import type { EditorView } from "@codemirror/view";
import { act, fireEvent, render, type RenderResult } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { HUD_PORTAL_ID } from "#lib/portal";
import { notifyToastProviderMounted, toastManager } from "../../lib/toast.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import {
  setActiveEditorDomainMode,
  setActiveEditorProjectId,
} from "../../codemirrorKeystavePlugin.ts";
import { wireCanvasMouseDown, wireCanvasPointerRelease } from "../canvas/interaction/pointerDrag.ts";
import { wireCanvasMouseMove } from "../canvas/interaction/pointerHover.ts";
import { CanvasPointerState, syncCanvasDragStyles } from "../canvas/interaction/pointerState.ts";
import { wb } from "../core/state.ts";
import { wireTimelineControls } from "../dock/timelineControls.ts";
import { wireGlobalShortcuts } from "../globalInput.ts";
import { applyLanguage } from "../language.ts";
import { closeByokModelCombobox } from "../settings/byokModelCombobox.ts";
import { resetByokSettingsStoreForTest } from "../settings/byokSettingsStore.ts";
import {
  resetEntityAvatarStoreForTest,
  setEntityAvatarSelection,
} from "../sidebar/entityAvatarStore.ts";
import { SettingsByokIsland } from "../ui/SettingsByokIsland.tsx";
import { initCodeMirrorEditor, syncEditorReadOnlyState } from "./codeMirrorSetup.ts";
import { initPureDocumentDrawerInteractions } from "./documentDrawer.ts";
import { setRightPanelView } from "../drawer/rightDrawer.ts";
import { flushCanvasEditorLine, syncCanvasEditorLine, saveMarkdownNow } from "./editorCore.ts";

// CodeMirror maps `Mod` to Cmd on macOS and to Ctrl elsewhere; the window handler accepts both.
const MOD_KEY: KeyboardEventInit = /Mac/.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true };

let view: EditorView;
let byokIslandRender: RenderResult | null = null;

beforeAll(() => {
  // happy-dom fires `selectionchange` synchronously while CodeMirror writes the DOM selection of a
  // focused editor, which re-enters `EditorView.update`; browsers queue it. The tests drive the
  // selection through transactions, so the editor never needs to read it back from the DOM.
  window.addEventListener("selectionchange", (ev) => ev.stopImmediatePropagation(), true);
  document.body.innerHTML = `
    <main id="unified-main-stage" data-stage-mode="canvas">
      <div id="ks-graph-pane">
        <div id="test-canvas-surface"></div>
        <canvas id="bitemporal-graph-canvas"></canvas>
      </div>
      <section id="ks-editor-pane" data-drawer-state="expanded">
        <div class="drawer-edge-grip"></div>
        <div id="cm6-editor-host"></div>
      </section>
    </main>
    <div id="aeon-scrubber-dock">
      <div id="kinetic-track-wrap" tabindex="0">
        <input type="range" id="time-scrubber-input" min="0" max="1" step="1" value="1" />
      </div>
    </div>
    <button type="button" id="toggle-right-drawer-btn"></button>
    <div id="organizer-status-host"><button type="button"></button></div>
    <div class="ap-conv-menu open" id="agent-conversation-menu" role="menu">
      <button type="button" class="ap-conv-item">Conversation</button>
    </div>
    <div class="source-extract-confirm-popover" id="source-extract-confirm-popover" role="dialog">
      <button type="button" data-extract-popover-action="cancel">Cancel</button>
    </div>
    <div class="ks-modal-backdrop" id="settings-modal">
      <div id="settings-byok-section" data-react-island="settings-byok"></div>
    </div>
    <div id="${HUD_PORTAL_ID}"></div>`;
  const host = document.getElementById("cm6-editor-host");
  const canvasEl = document.getElementById("bitemporal-graph-canvas") as HTMLCanvasElement | null;
  if (!host || !canvasEl) throw new Error("editor or canvas host missing");
  const pointer = new CanvasPointerState();
  const syncCanvasCursor = () => syncCanvasDragStyles(canvasEl, pointer);
  // Same order as `mountPanels()` then `wireHudControls()`: editor, drawer, canvas/timeline, global shortcuts last.
  resetByokSettingsStoreForTest();
  byokIslandRender = render(<SettingsByokIsland />);
  initCodeMirrorEditor(host, "");
  initPureDocumentDrawerInteractions();
  wireCanvasMouseDown(canvasEl, syncCanvasCursor, pointer);
  wireCanvasMouseMove(canvasEl, syncCanvasCursor, pointer);
  wireCanvasPointerRelease(canvasEl, syncCanvasCursor, pointer);
  wireTimelineControls();
  wireGlobalShortcuts();
  if (!wb.editorView) throw new Error("editor not mounted");
  view = wb.editorView;
});

afterAll(() => {
  byokIslandRender?.unmount();
  byokIslandRender = null;
});

beforeEach(() => {
  // A settled `temporary` drawer on the document view, in canvas mode.
  wb.activeStageMode = "canvas";
  wb.canvasDrawerState = "expanded";
  wb.rightPanelView = "doc";
  wb.rightDrawerState = {
    stageMode: "canvas",
    drawerState: "expanded",
    isOpen: true,
    expandMode: "temporary",
    lastExpandMode: "temporary",
    hoverOpen: false,
    hoverClickedInside: false,
  };
  wb.SNAP = {
    active_project_id: "p",
    active_project_root: "/p",
    active_branch_id: "main",
    active_file_path: "sources/a.md",
    projects: [],
    scene: { nodes: [] },
    entity_names: [],
  } as unknown as RuntimeSnapshot;
  syncEditorReadOnlyState();
  document.getElementById("agent-conversation-menu")?.classList.remove("open");
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "" } });
});

afterEach(() => {
  // Editing schedules an autosave through IPC; the tests only look at the drawer.
  if (wb.saveDebounceTimer) clearTimeout(wb.saveDebounceTimer);
  wb.saveDebounceTimer = null;
});

test("a hidden editor scrolls once on reveal and discards stale canvas locations", () => {
  const prevFocus = wb.focusedNodeId;
  const offset = wb.currentFrontmatterLineCount;
  try {
    wb.currentFrontmatterLineCount = 1;
    wb.rightPanelView = "agent";
    view.dispatch({ changes: { from: 0, insert: "one\ntwo\nthree" }, selection: { anchor: 0 } });
    wb.focusedNodeId = "a";
    syncCanvasEditorLine(2, "a");
    wb.focusedNodeId = "b";
    syncCanvasEditorLine(4, "b");
    expect(view.state.selection.main.empty).toBe(true);
    setRightPanelView("doc");
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe("three");
    expect(wb.pendingCanvasEditorJump).toBeNull();

    wb.canvasDrawerState = "closed";
    syncCanvasEditorLine(2, "b");
    wb.SNAP!.active_project_root = "/another";
    wb.canvasDrawerState = "expanded";
    flushCanvasEditorLine();
    expect(wb.pendingCanvasEditorJump).toBeNull();
    expect(view.state.doc.lineAt(view.state.selection.main.head).number).toBe(3);
  } finally {
    wb.focusedNodeId = prevFocus;
    wb.currentFrontmatterLineCount = offset;
    wb.pendingCanvasEditorJump = null;
  }
});

function pressInEditor(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const ev = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  view.contentDOM.dispatchEvent(ev);
  return ev;
}

function mousedownOn(target: Element): void {
  target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
}

/** Types `text` at the cursor with the editor focused, as a keystroke would. */
function typeInFocusedEditor(text: string): void {
  view.focus();
  const at = view.state.selection.main.head;
  view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length } });
}

test("Esc that closes the editor's autocomplete menu leaves a temporary drawer open", () => {
  typeInFocusedEditor("- [");
  const menu = document.querySelector<HTMLElement>(".cm-ks-autocomplete-menu");
  expect(menu?.classList.contains("open")).toBe(true);

  const ev = pressInEditor("Escape");

  expect(ev.defaultPrevented).toBe(true);
  expect(menu?.classList.contains("open")).toBe(false);
  expect(wb.canvasDrawerState).toBe("expanded");
});

test("Esc that collapses an editor selection leaves a temporary drawer open", () => {
  view.dispatch({ changes: { from: 0, insert: "selected" }, selection: { anchor: 0, head: 8 } });

  pressInEditor("Escape");

  expect(view.state.selection.main.empty).toBe(true);
  expect(wb.canvasDrawerState).toBe("expanded");
});

test("Esc that the editor ignores still closes a temporary drawer", () => {
  const ev = pressInEditor("Escape");

  expect(ev.defaultPrevented).toBe(false);
  expect(wb.canvasDrawerState).toBe("closed");
});

test("structured cases/* documents lock CodeMirror to read-only while editable sources/* notes allow input", () => {
  expect(view.state.readOnly).toBe(false);
  wb.SNAP = {
    ...(wb.SNAP as RuntimeSnapshot),
    active_file_path: "cases/a.md",
  };
  syncEditorReadOnlyState();
  expect(view.state.readOnly).toBe(true);
});

test.each(["k", "j"])("Mod-%s in the editor opens the assistant once instead of opening and closing it", (key) => {
  pressInEditor(key, MOD_KEY);

  expect(wb.rightPanelView).toBe("agent");
  expect(wb.canvasDrawerState).toBe("expanded");

  // The second press comes from the composer the assistant focused and closes the drawer.
  window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...MOD_KEY }));
  expect(wb.canvasDrawerState).toBe("closed");
});

test("Shift-Mod-k deletes the editor line without toggling the assistant", () => {
  view.dispatch({ changes: { from: 0, insert: "first\nsecond" }, selection: { anchor: 0 } });

  pressInEditor("K", { ...MOD_KEY, shiftKey: true, keyCode: 75 });

  expect(view.state.doc.toString()).toBe("second");
  expect(wb.rightPanelView).toBe("doc");
  expect(wb.canvasDrawerState).toBe("expanded");
});

test("a mousedown on an autocomplete item applies it and keeps a temporary drawer open", () => {
  typeInFocusedEditor("- [");
  const item = document.querySelector<HTMLElement>(".cm-ks-autocomplete-menu .cm-ks-ac-item");
  if (!item) throw new Error("autocomplete menu did not open");

  mousedownOn(item);

  expect(view.state.doc.toString()).toMatch(/^- \[[^\][\s]+\]/);
  expect(wb.canvasDrawerState).toBe("expanded");
});

test.each(["#agent-conversation-menu .ap-conv-item", "#source-extract-confirm-popover button", "#organizer-status-host button"])(
  "a mousedown in %s keeps a temporary drawer open",
  (selector) => {
    const target = document.querySelector(selector);
    if (!target) throw new Error(`${selector} missing`);

    mousedownOn(target);

    expect(wb.canvasDrawerState).toBe("expanded");
  },
);

test("a mousedown in the BYOK model list keeps a temporary drawer open", () => {
  // The settings modal's React model combobox opens its list inside `#ks-react-portal`.
  const input = document.getElementById("settings-byok-model-input");
  if (!input) throw new Error("BYOK model input missing");
  fireEvent.focus(input);
  const portal = document.querySelector(".ks-byok-model-portal.open");
  if (!portal) throw new Error("BYOK model list did not open");

  mousedownOn(portal.querySelector("[data-model-id]") ?? portal);

  expect(wb.canvasDrawerState).toBe("expanded");
  act(() => {
    closeByokModelCombobox();
  });
});

test("a mousedown on the canvas still closes a temporary drawer and spares a pinned one", () => {
  const canvas = document.getElementById("test-canvas-surface");
  if (!canvas) throw new Error("canvas missing");

  wb.rightDrawerState = { ...wb.rightDrawerState, expandMode: "pinned", lastExpandMode: "pinned" };
  mousedownOn(canvas);
  expect(wb.canvasDrawerState).toBe("expanded");

  wb.rightDrawerState = { ...wb.rightDrawerState, expandMode: "temporary", lastExpandMode: "temporary" };
  mousedownOn(canvas);
  expect(wb.canvasDrawerState).toBe("closed");
});

test("Mod-a on the canvas suppresses browser page selection while inputs keep native Select All", () => {
  const canvas = document.getElementById("test-canvas-surface");
  const input = document.getElementById("settings-byok-model-input");
  if (!canvas || !input) throw new Error("test elements missing");

  const canvasEv = new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true, ...MOD_KEY });
  canvas.dispatchEvent(canvasEv);
  expect(canvasEv.defaultPrevented).toBe(true);

  const inputEv = new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true, ...MOD_KEY });
  input.dispatchEvent(inputEv);
  expect(inputEv.defaultPrevented).toBe(false);
});

test("switching language refreshes open CodeMirror Live-Preview node_type pills between zh and en", () => {
  wb.SNAP = null;
  setActiveEditorDomainMode("decision_os");
  view.dispatch({
    changes: {
      from: 0,
      to: view.state.doc.length,
      insert: "# Case\n- [fact] #f-101 @2026-06-17 Initial fact",
    },
    // Keep cursor on line 1 (`# Case`) so line 2 (`- [fact] ...`) renders its Live-Preview pills
    selection: { anchor: 0 },
  });

  applyLanguage("en");
  const enPill = document.querySelector<HTMLElement>("#cm6-editor-host .cm-ks-node_type");
  expect(enPill?.textContent).toBe("Fact");

  applyLanguage("zh");
  const zhPill = document.querySelector<HTMLElement>("#cm6-editor-host .cm-ks-node_type");
  expect(zhPill?.textContent).toBe("痛点");
});

test("node presses keep drag feedback on the canvas until the first move past the drag threshold", () => {
  const canvas = document.querySelector<HTMLCanvasElement>("#bitemporal-graph-canvas")!;
  const boxes = wb.renderedNodeHitBoxes;
  const positions = wb.customNodePosMap;
  const energy = wb.cameraMotionEnergy;
  const mode = wb.activeViewMode;
  try {
    wb.customNodePosMap = new Map();
    wb.activeViewMode = "2d";
    wb.renderedNodeHitBoxes = [{
      node_id: "a", branch_id: "main", case_id: "c", line_number: 1,
      nodeWx: 0, nodeWy: 0, wx: -5000, wy: -5000, ww: 10000, wh: 10000,
      isActiveDoc: true, isSelectable: true,
    }];
    const press = { button: 0, clientX: 60, clientY: 70 };
    expect(fireEvent.mouseDown(canvas, press)).toBe(false);
    expect(canvas.dataset.dragging).toBe("true");
    expect(document.body.classList.contains("ks-canvas-dragging")).toBe(false);
    fireEvent.mouseUp(canvas, press);
    expect(canvas.dataset.dragging).toBeUndefined();
    fireEvent.mouseDown(canvas, press);
    fireEvent.mouseMove(canvas, { ...press, clientX: 64 });
    expect(document.body.classList.contains("ks-canvas-dragging")).toBe(false);
    expect(wb.customNodePosMap.size).toBe(0);
    fireEvent.mouseMove(canvas, { ...press, clientX: 65 });
    expect(document.body.classList.contains("ks-canvas-dragging")).toBe(true);
    expect(wb.customNodePosMap.size).toBe(1);
    window.dispatchEvent(new Event("blur"));
    expect(document.body.classList.contains("ks-canvas-dragging")).toBe(false);
    expect(canvas.dataset.dragging).toBeUndefined();
  } finally {
    window.dispatchEvent(new Event("blur"));
    wb.renderedNodeHitBoxes = boxes;
    wb.customNodePosMap = positions;
    wb.activeViewMode = mode;
    wb.cameraMotionEnergy = energy;
  }
});

test("clicking or Shift-dragging the canvas, timeline or grip prevents DOM range selection and cleans up on blur (PIT-46)", () => {
  const canvasEl = document.getElementById("bitemporal-graph-canvas");
  const trackWrap = document.getElementById("kinetic-track-wrap");
  const editorPane = document.getElementById("ks-editor-pane");
  if (!canvasEl || !trackWrap || !editorPane) throw new Error("test elements missing");

  // 1. Canvas Shift+mousedown prevents extending an editor selection, blurs CodeMirror, and clears on blur
  wb.rightDrawerState = { ...wb.rightDrawerState, expandMode: "pinned", lastExpandMode: "pinned" };
  view.focus();
  expect(view.hasFocus).toBe(true);

  const canvasDown = new MouseEvent("mousedown", {
    bubbles: true,
    cancelable: true,
    button: 0,
    shiftKey: true,
    clientX: 120,
    clientY: 120,
  });
  canvasEl.dispatchEvent(canvasDown);
  expect(canvasDown.defaultPrevented).toBe(true);
  expect(document.activeElement).not.toBe(view.contentDOM);
  expect(document.body.classList.contains("ks-canvas-dragging")).toBe(true);

  window.dispatchEvent(new Event("blur"));
  expect(document.body.classList.contains("ks-canvas-dragging")).toBe(false);

  // 2. Timeline left-drag / Shift+drag calls preventDefault(), locks body.ks-timeline-dragging, and clears on blur
  wb.timelinePoints = [
    {
      date: "2026-06-17",
      label: "06-17",
      summary: "Day 1",
      factCount: 1,
      noteCount: 0,
      decisionCount: 0,
      falsifiedCount: 0,
      nodeIds: ["#f-101"],
    },
    {
      date: null,
      label: "最新",
      summary: "Latest",
      factCount: 1,
      noteCount: 0,
      decisionCount: 0,
      falsifiedCount: 0,
      nodeIds: ["ALL"],
    },
  ];
  const tlDown = new MouseEvent("mousedown", {
    bubbles: true,
    cancelable: true,
    button: 0,
    shiftKey: true,
    clientX: 64,
    clientY: 12,
  });
  trackWrap.dispatchEvent(tlDown);
  expect(tlDown.defaultPrevented).toBe(true);
  expect(trackWrap.getAttribute("data-timeline-scrubbing")).toBe("true");
  expect(document.body.classList.contains("ks-timeline-dragging")).toBe(true);

  window.dispatchEvent(new Event("blur"));
  expect(trackWrap.hasAttribute("data-timeline-scrubbing")).toBe(false);
  expect(document.body.classList.contains("ks-timeline-dragging")).toBe(false);

  // 3. Drawer left-edge resize grip clears data-drawer-resizing and ks-drawer-resizing on window blur
  const gripDown = new MouseEvent("mousedown", {
    bubbles: true,
    cancelable: true,
    button: 0,
    clientX: 0,
    clientY: 40,
  });
  editorPane.dispatchEvent(gripDown);
  expect(gripDown.defaultPrevented).toBe(true);
  expect(editorPane.getAttribute("data-drawer-resizing")).toBe("true");
  expect(document.body.classList.contains("ks-drawer-resizing")).toBe(true);

  window.dispatchEvent(new Event("blur"));
  expect(editorPane.hasAttribute("data-drawer-resizing")).toBe(false);
  expect(document.body.classList.contains("ks-drawer-resizing")).toBe(false);
});

test("CodeMirror Live-Preview @entity pills embed entity avatars and refresh live on entityAvatarStore updates", () => {
  resetEntityAvatarStoreForTest();
  setActiveEditorProjectId("proj-cm6");
  try {
    view.dispatch({
      changes: {
        from: 0,
        to: view.state.doc.length,
        insert: "# Case\n- [fact] #f-202 @Elena met @[New York] team",
      },
      selection: { anchor: 0 },
    });

    const pills = Array.from(
      document.querySelectorAll<HTMLElement>("#cm6-editor-host .cm-ks-entity_tag"),
    );
    expect(pills.length).toBe(2);
    expect(pills[0]?.classList.contains("has-entity-avatar")).toBe(true);
    expect(pills[0]?.textContent).toBe("@Elena");
    expect(pills[1]?.textContent).toBe("@New York");

    const elenaImg = pills[0]?.querySelector<HTMLImageElement>("img.ks-entity-avatar-svg");
    expect(elenaImg).not.toBeNull();
    expect(elenaImg?.getAttribute("data-avatar-style")).toBe("dicebear-gaze");
    expect(elenaImg?.getAttribute("src")).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);

    // Updating Elena's built-in avatar refreshes the open CodeMirror pill immediately
    setEntityAvatarSelection("proj-cm6", "Elena", {
      styleId: "voxel-bot",
      presetSeed: "ks-preset-02",
    });

    const refreshedImg = document.querySelector<HTMLImageElement>(
      '#cm6-editor-host .cm-ks-entity_tag[data-raw="@Elena"] img.ks-entity-avatar-svg',
    );
    expect(refreshedImg?.getAttribute("data-avatar-style")).toBe("dicebear-voxel-bot");
  } finally {
    setActiveEditorProjectId("");
    resetEntityAvatarStoreForTest();
  }
});

async function withMockSaveIpc(
  handler: (payload: Record<string, unknown>) => Promise<unknown>,
  fn: (ctx: {
    toastAddSpy: ReturnType<typeof vi.spyOn>;
    savedPayloads: Array<Record<string, unknown>>;
  }) => Promise<void>,
): Promise<void> {
  const prevTauri = (window as unknown as { __TAURI__?: unknown }).__TAURI__;
  const prevLoaded = wb.lastLoadedFullContent;
  const prevFrontmatter = wb.currentRawFrontmatterBlock;
  const savedPayloads: Array<Record<string, unknown>> = [];
  const unmountToast = notifyToastProviderMounted();
  const toastAddSpy = vi.spyOn(toastManager, "add");
  (window as unknown as { __TAURI__: unknown }).__TAURI__ = {
    core: {
      invoke: async (_cmd: string, args: { command?: string; payload?: Record<string, unknown> }) => {
        if (args.command === "save_markdown_file") {
          const payload = args.payload ?? {};
          savedPayloads.push(payload);
          return handler(payload);
        }
        return { snapshot_omitted: true };
      },
    },
  };
  try {
    await fn({ toastAddSpy, savedPayloads });
  } finally {
    if (prevTauri === undefined) {
      delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
    } else {
      (window as unknown as { __TAURI__: unknown }).__TAURI__ = prevTauri;
    }
    wb.lastLoadedFullContent = prevLoaded;
    wb.currentRawFrontmatterBlock = prevFrontmatter;
    toastAddSpy.mockRestore();
    unmountToast();
  }
}

test("saveMarkdownNow succeeds silently and surfaces error toasts when IPC fails", async () => {
  wb.lastLoadedFullContent = "original body";
  await withMockSaveIpc(
    async () => ({ snapshot_omitted: true }),
    async ({ toastAddSpy, savedPayloads }) => {
      const ok = await saveMarkdownNow("sources/a.md", "updated body");
      expect(ok).toBe(true);
      expect(savedPayloads).toMatchObject([{ rel_path: "sources/a.md", content: "updated body" }]);
      expect(wb.lastLoadedFullContent).toBe("updated body");
      expect(toastAddSpy).not.toHaveBeenCalled();
    },
  );

  wb.lastLoadedFullContent = "original body";
  await withMockSaveIpc(
    async () => ({ snapshot_omitted: true, error: "disk read-only" }),
    async ({ toastAddSpy }) => {
      const ok = await saveMarkdownNow("sources/a.md", "failed body");
      expect(ok).toBe(false);
      expect(wb.lastLoadedFullContent).toBe("original body");
      expect(toastAddSpy).toHaveBeenCalledTimes(1);
      expect(toastAddSpy.mock.calls[0]?.[0]).toMatchObject({
        id: "ks-save-markdown-error",
        type: "error",
        data: { badge: "ERROR" },
      });
      expect(String(toastAddSpy.mock.calls[0]?.[0]?.title)).toContain("disk read-only");
    },
  );

  wb.lastLoadedFullContent = "original body";
  await withMockSaveIpc(
    async () => {
      throw new Error("IPC bridge offline");
    },
    async ({ toastAddSpy }) => {
      const ok = await saveMarkdownNow("sources/a.md", "rejected body");
      expect(ok).toBe(false);
      expect(wb.lastLoadedFullContent).toBe("original body");
      expect(toastAddSpy).toHaveBeenCalledTimes(1);
      expect(toastAddSpy.mock.calls[0]?.[0]).toMatchObject({
        id: "ks-save-markdown-error",
        type: "error",
        data: { badge: "ERROR" },
      });
      expect(String(toastAddSpy.mock.calls[0]?.[0]?.title)).toContain("IPC bridge offline");
    },
  );
});

test("Mod-s clears pending debounce and only toasts SYNC when save succeeds", async () => {
  await withMockSaveIpc(
    async () => ({ snapshot_omitted: true }),
    async ({ toastAddSpy, savedPayloads }) => {
      wb.currentRawFrontmatterBlock = "";
      typeInFocusedEditor("hello world");
      expect(wb.saveDebounceTimer).not.toBeNull();

      pressInEditor("s", MOD_KEY);
      expect(wb.saveDebounceTimer).toBeNull();

      await vi.waitFor(() => {
        expect(toastAddSpy).toHaveBeenCalledTimes(1);
      });
      expect(savedPayloads).toMatchObject([{ rel_path: "sources/a.md", content: "hello world" }]);
      expect(toastAddSpy.mock.calls[0]?.[0]).toMatchObject({
        type: "success",
        title: "Saved sources/a.md",
        data: { badge: "SYNC" },
      });
    },
  );

  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "" } });

  await withMockSaveIpc(
    async () => ({ snapshot_omitted: true, error: "permission denied" }),
    async ({ toastAddSpy }) => {
      wb.currentRawFrontmatterBlock = "";
      typeInFocusedEditor("blocked edit");
      expect(wb.saveDebounceTimer).not.toBeNull();

      pressInEditor("s", MOD_KEY);
      expect(wb.saveDebounceTimer).toBeNull();

      await vi.waitFor(() => {
        expect(toastAddSpy).toHaveBeenCalledTimes(1);
      });
      expect(toastAddSpy.mock.calls[0]?.[0]).toMatchObject({
        id: "ks-save-markdown-error",
        type: "error",
        data: { badge: "ERROR" },
      });
      expect(String(toastAddSpy.mock.calls[0]?.[0]?.title)).toContain("permission denied");
    },
  );
});

test("only pointer clicks inside the resize grip collapse the temporary drawer", () => {
  const pane = document.getElementById("ks-editor-pane")!;
  const rect = vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 0, 400, 700));
  const click = (clientX: number, detail: number) =>
    pane.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX, detail }));
  try {
    click(0, 0);
    click(102, 0);
    click(99, 1);
    click(112, 1);
    expect(wb.canvasDrawerState).toBe("expanded");
    click(102, 1);
    expect(wb.canvasDrawerState).toBe("closed");
  } finally {
    rect.mockRestore();
  }
});
