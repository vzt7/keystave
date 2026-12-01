import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { hooks } from "../core/hooks.ts";
import { hudStore } from "../core/hudStore.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { resetDrawerStoreForTest } from "../drawer/drawerStore.ts";
import { renderObsidianPropertiesPanel } from "../editor/propertiesPanel.ts";
import { closeSourceExtractConfirmPopover } from "../editor/sourceCitations.ts";
import { DocHeaderPropertiesIsland } from "./DocHeaderPropertiesIsland.tsx";

const prevSnap = wb.SNAP;
const prevSelectedIds = new Set(wb.selectedNodeIds);
const prevFocusedId = wb.focusedNodeId;
const prevExtractHook = hooks.extractSourceViaAgent;
const prevInspectorHook = hooks.openNodeInspector;

let extractedCalls: Array<{ sourcePath?: string; rawExcerpt?: string; lineRange?: string }> = [];
let inspectorCalls: Array<Record<string, unknown>> = [];

function makeSnap(filePath: string, readOnlyNewerFormat = false): RuntimeSnapshot {
  return {
    active_project_id: "proj-doc",
    active_branch_id: "main",
    active_file_path: filePath,
    read_only_newer_format: readOnlyNewerFormat,
    projects: [{ project_id: "proj-doc", name: "Proj Doc", root_path: "/tmp/p", case_count: 1 }],
    vault_files: [
      { id: "c1", rel_path: "cases/c1.md", title: "Latency Case", kind: "case" },
      { id: "note-1", rel_path: "sources/note-1.md", title: "Interview Note", kind: "source" },
    ],
    scene: {
      nodes: [
        {
          node_id: "#d-1",
          case_id: "c1",
          branch_id: "main",
          tier: "case",
          kind: "decision",
          content: "Adopt queue",
          sources: ["sources/note-1.md#L2-L4"],
        },
      ],
      edges: [],
    },
    overview: { recent_mutations: [], what_if_details: [] },
  } as unknown as RuntimeSnapshot;
}

beforeEach(() => {
  extractedCalls = [];
  inspectorCalls = [];
  wb.currentLang = "zh";
  hudStore.getState().setLang("zh");
  wb.selectedNodeIds = new Set();
  wb.focusedNodeId = null;
  wb.sourceReturnBreadcrumb = null;
  resetDrawerStoreForTest();
  closeSourceExtractConfirmPopover("close");
  hooks.extractSourceViaAgent = async (opts) => {
    extractedCalls.push(opts ?? {});
  };
  hooks.openNodeInspector = (opts) => {
    inspectorCalls.push(opts as unknown as Record<string, unknown>);
  };

  document.body.innerHTML = `
    <div class="ks-doc-header" id="ks-doc-header" data-react-island="doc-header"></div>
    <div id="ks-react-portal"></div>
  `;
});

afterEach(() => {
  cleanup();
  wb.SNAP = prevSnap;
  wb.selectedNodeIds = prevSelectedIds;
  wb.focusedNodeId = prevFocusedId;
  hooks.extractSourceViaAgent = prevExtractHook;
  hooks.openNodeInspector = prevInspectorHook;
  closeSourceExtractConfirmPopover("close");
  resetDrawerStoreForTest();
});

test("DocHeaderPropertiesIsland renders frontmatter properties and source extraction confirm popover", () => {
  wb.SNAP = makeSnap("sources/note-1.md");
  hudStore.getState().setSnapshot(wb.SNAP);

  render(<DocHeaderPropertiesIsland />);

  act(() => {
    renderObsidianPropertiesPanel(
      "---\ntitle: Interview Note\nstatus: active\ntags: [ops, latency]\nsummary: Core findings\n---\nBody text\n",
    );
  });

  expect(document.getElementById("obs-doc-title")?.textContent).toBe("Interview Note");
  expect(document.querySelectorAll("#obs-properties-grid .obs-tag-pill").length).toBe(2);
  expect(document.querySelector("#obs-properties-grid .obs-status-active")).not.toBeNull();

  const bar = document.getElementById("source-manuscript-bar")!;
  expect(bar.classList.contains("mode-source")).toBe(true);

  // Open secondary confirmation popover in #ks-react-portal
  fireEvent.click(document.getElementById("extract-source-to-case-btn")!);
  const pop = document.querySelector("#ks-react-portal #source-extract-confirm-popover");
  expect(pop).not.toBeNull();
  expect(pop?.getAttribute("data-confirm-open")).toBe("true");

  // Confirming triggers hooks.extractSourceViaAgent and closes popover
  fireEvent.click(pop!.querySelector('[data-extract-popover-action="confirm"]')!);
  expect(extractedCalls.length).toBe(1);
  expect(extractedCalls[0]?.sourcePath).toBe("sources/note-1.md");
  expect(document.getElementById("source-extract-confirm-popover")).toBeNull();
});

test("DocHeaderPropertiesIsland renders structured provenance chips and inspector actions on case docs", () => {
  wb.SNAP = makeSnap("cases/c1.md");
  wb.focusedNodeId = "d-1";
  hudStore.getState().setSnapshot(wb.SNAP);

  render(<DocHeaderPropertiesIsland />);

  const bar = document.getElementById("source-manuscript-bar")!;
  expect(bar.classList.contains("mode-provenance")).toBe(true);
  expect(bar.getAttribute("data-structured-readonly")).toBe("true");
  expect(bar.querySelectorAll(".smb-source-chip").length).toBe(1);

  fireEvent.click(document.getElementById("doc-add-node-btn")!);
  fireEvent.click(document.getElementById("doc-edit-node-btn")!);
  expect(inspectorCalls.map((c) => c.mode)).toEqual(["create", "edit"]);
});
