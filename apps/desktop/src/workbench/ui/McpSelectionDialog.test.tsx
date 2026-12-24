import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { captureMcpSelection, openMcpSelection } from "../canvas/mcpSelection.ts";
import { syncCanvasSelectionState } from "../canvas/selection.ts";
import { dialogStore } from "../core/dialogStore.ts";
import { hudStore } from "../core/hudStore.ts";
import { t } from "../core/i18n.ts";
import { installHeadlessSnapshot } from "../core/ipcSnapshots.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { McpSelectionDialog } from "./McpSelectionDialog.tsx";

const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
const alt = "what-if/sim";
const selected = (ids: string[]) => syncCanvasSelectionState({
  selectedNodeIds: ids, pinnedDetailNodeIds: ids, focusedNodeId: ids.at(-1) ?? null,
});
function update(changes: Partial<RuntimeSnapshot>) {
  installHeadlessSnapshot({ ...wb.SNAP!, ...changes });
  hudStore.getState().setSnapshot(wb.SNAP!);
}
function clipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
}
const copyButton = () => document.querySelector<HTMLButtonElement>("#mcp-selection-copy")!;
const field = () => document.querySelector<HTMLTextAreaElement>("#mcp-selection-preview")!;
const read = () => JSON.parse(captureMcpSelection()!.text);

beforeEach(() => {
  document.body.innerHTML = '<div id="ks-react-portal"></div><textarea id="agent-composer-input">secret-draft</textarea>';
  const base = {
    node_id: "a", branch_id: "main", case_id: "launch", tier: "case",
    recorded_at: "2026-09-09", event_time: "2026-09-08", status: "active", content: "private prose",
  };
  wb.showAllWhatIfBranches = true;
  wb.currentLang = "zh";
  wb.agentFollowCanvas = false;
  update({
    active_project_id: "project-x", active_project_root: "/private/local", active_branch_id: "main",
    active_file_path: "sources/private.md", active_file_content: "private notes",
    scrubber_timestamp: "2026-09-09", system_tray: { mcp_project_scope: "all" },
    vault_files: [
      { kind: "case", id: "launch", rel_path: "cases/launch.md" },
      { kind: "principle", id: "launch", rel_path: "principles/reasoning.md" },
    ],
    overview: { branches: ["main", alt], what_if_details: [{ branch_id: alt, generation_id: "first" }] },
    scene: {
      nodes: [
        base, { ...base, node_id: "p", tier: "principle" },
        { ...base, branch_id: alt, is_branch_step: true },
        { ...base, node_id: "inherited" },
        { ...base, node_id: "inherited", branch_id: alt, is_branch_step: false },
      ],
      edges: [],
    },
  } as unknown as RuntimeSnapshot);
  selected(["a", "a::" + alt, "p"]);
});

afterEach(() => {
  cleanup();
  dialogStore.getState().closeAll();
  selected([]);
  installHeadlessSnapshot(null);
  hudStore.setState({ snapshot: null });
  wb.showAllWhatIfBranches = false;
  wb.agentFollowCanvas = true;
  wb.pendingScrubberTimestamp = undefined;
  if (original) Object.defineProperty(navigator, "clipboard", original);
  else Reflect.deleteProperty(navigator, "clipboard");
  document.body.replaceChildren();
});

test("a preview contains only visible references and explicit MCP read arguments, even with Chat follow off", async () => {
  let finish!: () => void;
  const write = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  clipboard(write);
  openMcpSelection();
  render(<McpSelectionDialog />);
  expect(dialogStore.getState().hasOpenDialog()).toBe(true);
  const text = field().value;
  expect(text).not.toMatch(/secret|private|draft|sources\//);
  const shared = { project_id: "project-x", switch_project: false, as_of_time: "2026-09-09" };
  expect(JSON.parse(text)).toMatchObject({
    ...shared, active_branch_id: "main",
    selection: [
      { node_id: "a", branch_id: "main", path: "cases/launch.md" },
      { node_id: "a", branch_id: alt, path: "what-if/sim.md" },
      { node_id: "p", branch_id: "main", path: "principles/reasoning.md" },
    ],
    keystave_recall: [
      { ...shared, branch_id: "main", case_ids: ["launch"] },
      { ...shared, branch_id: "main", include_principles: true },
      { ...shared, branch_id: alt, case_ids: ["launch"] },
    ],
  });
  expect(JSON.parse(text).keystave_recall[1]).not.toHaveProperty("case_ids");
  expect(write).not.toHaveBeenCalled();
  fireEvent.click(copyButton());
  expect(write).toHaveBeenCalledExactlyOnceWith(text);
  expect(copyButton().textContent).toBe(t("canvas.mcpCopy"));
  await act(async () => finish());
  expect(copyButton().textContent).toBe(t("copy.done"));
  act(() => { dialogStore.getState().closeAll(); });
  expect(field()).toBeNull();
  expect(document.querySelector<HTMLTextAreaElement>("#agent-composer-input")!.value).toBe("secret-draft");
  expect([...wb.selectedNodeIds]).toEqual(["a", "a::" + alt, "p"]);
});

test("an inherited mainline node keeps the source file while the simulated status uses the active branch", () => {
  wb.showAllWhatIfBranches = false;
  update({ active_branch_id: alt });
  selected(["inherited"]);
  wb.pendingScrubberTimestamp = null;
  const payload = read();
  expect(payload.as_of_time).toBeNull();
  expect(payload.selection).toEqual([{
    node_id: "inherited", branch_id: "main", path: "cases/launch.md", recall_branch_id: alt,
  }]);
  expect(payload.keystave_recall).toEqual([{
    project_id: "project-x", switch_project: false, branch_id: alt, case_ids: ["launch"],
  }]);
});

test("an empty, stale, or historical selection cannot silently become a broader read", () => {
  selected([]);
  expect(captureMcpSelection()).toBeNull();
  selected(["a", "missing"]);
  expect(captureMcpSelection()).toBeNull();
  selected(["a"]);
  wb.pendingScrubberTimestamp = "2026-09-08";
  expect(captureMcpSelection()).toBeNull();
  wb.pendingScrubberTimestamp = null;
  update({ active_project_id: "all" });
  expect(captureMcpSelection()).toBeNull();
});

test("a clipboard rejection selects the exact preview for manual copy and allows retry", async () => {
  clipboard(async () => { throw new Error("Denied"); });
  openMcpSelection();
  render(<McpSelectionDialog />);
  await act(async () => { fireEvent.click(copyButton()); });
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(t("copy.failed"));
  expect(field().selectionEnd).toBe(field().value.length);
  expect(copyButton().disabled).toBe(false);
});

test("a pinned MCP project mismatch explains how to reconnect and withholds the text", () => {
  update({ system_tray: { ...wb.SNAP!.system_tray!, mcp_project_scope: "different" } });
  openMcpSelection();
  render(<McpSelectionDialog />);
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(t("canvas.mcpScopeMismatch"));
  expect(field()).toBeNull();
  expect(copyButton().disabled).toBe(true);
});

test.each(["project", "branch", "selection", "date"])("a changed %s invalidates the preview and pending copy", async reason => {
  let finish!: () => void;
  clipboard(() => new Promise<void>(resolve => { finish = resolve; }));
  openMcpSelection();
  render(<McpSelectionDialog />);
  fireEvent.click(copyButton());
  act(() => {
    if (reason === "project") update({ active_project_root: "/new" });
    if (reason === "branch") update({ overview: { ...wb.SNAP!.overview, what_if_details: [] } });
    if (reason === "selection") selected(["p"]);
    if (reason === "date") update({ scrubber_timestamp: null });
  });
  await act(async () => finish());
  expect(field()).toBeNull();
  expect(copyButton().disabled).toBe(true);
  expect(copyButton().textContent).not.toBe(t("copy.done"));
});
