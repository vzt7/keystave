import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { hooks } from "../core/hooks.ts";
import { hudStore } from "../core/hudStore.ts";
import { t } from "../core/i18n.ts";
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

test("DocHeaderPropertiesIsland renders frontmatter properties and clean source status bar without header extract button", () => {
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
  const status = document.querySelector("#obs-properties-grid .obs-status-badge.ks-status-chip");
  expect(status?.getAttribute("data-tone")).toBe("active");
  expect(status?.textContent).toBe("active");

  const bar = document.getElementById("source-manuscript-bar")!;
  expect(bar.classList.contains("mode-source")).toBe(true);
  // Extraction triggers are consolidated in the left sidebar document list.
  expect(document.getElementById("extract-source-to-case-btn")).toBeNull();
  expect(document.getElementById("source-extract-confirm-popover")).toBeNull();
  expect(extractedCalls.length).toBe(0);
});

test("frontmatter status chips follow the current document without treating custom values as classes", () => {
  wb.SNAP = makeSnap("sources/note-1.md");
  hudStore.getState().setSnapshot(wb.SNAP);
  render(<DocHeaderPropertiesIsland />);

  for (const value of ["stale", "falsified", "pending review"]) {
    act(() => renderObsidianPropertiesPanel(`---\ntitle: Note\nstatus: ${value}\n---\nBody\n`));
    const badge = document.querySelector(".obs-status-badge.ks-status-chip");
    expect(badge?.getAttribute("data-tone")).toBe(value);
    expect(badge?.textContent).toBe(value);
    expect(badge?.classList.contains("review")).toBe(false);
  }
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

test("an unreadable config names the file to repair and leaves the inspector disabled", () => {
  const snap = { ...makeSnap("cases/c1.md", true), project_config_unreadable: true };
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);
  render(<DocHeaderPropertiesIsland />);
  expect(document.querySelector(".smb-badge")?.textContent).toContain(".keystave/config.toml");
  expect(document.getElementById("doc-add-node-btn")).toBeNull();
  expect(document.getElementById("doc-edit-node-btn")).toBeNull();
});

test("a disconnected project points to relocation instead of an app upgrade", () => {
  const snap = makeSnap("cases/c1.md", true);
  snap.projects![0]!.path_missing = true;
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);
  render(<DocHeaderPropertiesIsland />);
  expect(document.querySelector(".smb-badge")?.textContent).toContain(t("modal.relocateTitle"));
  expect(document.getElementById("doc-edit-node-btn")).toBeNull();
});

test("a stale sandbox selection never offers to edit its namesake on main", () => {
  const snap = makeSnap("cases/c1.md");
  const branch = "what-if/alternate";
  wb.SNAP = snap;
  wb.focusedNodeKey = `d-1::${branch}`;
  wb.selectedNodeIds.add(wb.focusedNodeKey);
  hudStore.getState().setSnapshot(snap);
  render(<DocHeaderPropertiesIsland />);
  expect(document.getElementById("doc-edit-node-btn")).toBeNull();

  const step = { ...snap.scene.nodes[0], branch_id: branch, is_branch_step: true };
  const next = { ...snap, scene: { ...snap.scene, nodes: [...snap.scene.nodes, step] } };
  wb.SNAP = next;
  act(() => hudStore.getState().setSnapshot(next));
  fireEvent.click(document.getElementById("doc-edit-node-btn")!);
  expect(inspectorCalls).toEqual([{ mode: "edit", nodeId: "d-1", caseId: "c1", branchId: branch }]);
});

test("document titles, implicit citations and node creation use the exact tier and authored ID", () => {
  const snap = makeSnap("principles/c1.md");
  snap.vault_files.push({ id: "c1", rel_path: snap.active_file_path, title: "Rule set", kind: "principle" });
  snap.scene.nodes.push({ ...snap.scene.nodes[0], node_id: "#p-1", tier: "principle", sources: ["sources/p.md"] });
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);
  render(<DocHeaderPropertiesIsland />);
  expect(document.getElementById("active-tab-filename")?.textContent).toContain("Rule set");
  const citations = () => Array.from(document.querySelectorAll(".smb-source-chip"), el => el.getAttribute("data-source-node"));
  expect(citations()).toEqual(["p-1"]);
  const renamed = { ...snap, active_file_path: "cases/custom-name.md", vault_files: snap.vault_files.map(
    file => file.kind === "case" ? { ...file, rel_path: "cases/custom-name.md" } : file,
  ) };
  wb.SNAP = renamed;
  act(() => hudStore.getState().setSnapshot(renamed));
  expect(citations()).toEqual(["d-1"]);
  fireEvent.click(document.getElementById("doc-add-node-btn")!);
  expect(inspectorCalls).toEqual([{ mode: "create", caseId: "c1", branchId: "main" }]);
});
