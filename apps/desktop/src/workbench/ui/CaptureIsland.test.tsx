import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { discussNodesWithAgent, onAgentFeedClick } from "../agent/agentFeedActions.ts";
import { renderAgentChatFeed, resetAgentSessionFeedsForTest, syncAgentProjectScope } from "../agent/agentRender.ts";
import { buildFeedFromTranscript } from "../agent/agentTranscriptFeed.ts";
import { captureScope, captureStore } from "../agent/captureStore.ts";
import { configureOrganizer, organizerStore, retryOrganizer, saveCapture } from "../agent/organizer.ts";
import { dialogStore } from "../core/dialogStore.ts";
import { hooks } from "../core/hooks.ts";
import { hudStore } from "../core/hudStore.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { wireGlobalShortcuts } from "../globalInput.ts";
import { CaptureIsland } from "./CaptureIsland.tsx";

vi.mock("../agent/organizer.ts", async importOriginal => ({
  ...await importOriginal<typeof import("../agent/organizer.ts")>(),
  saveCapture: vi.fn(),
  configureOrganizer: vi.fn(),
  retryOrganizer: vi.fn(),
}));

const element = (id: string) => document.getElementById(id) as HTMLButtonElement;
const input = () => document.querySelector<HTMLTextAreaElement>("#capture-input")!;
const chat = () => document.querySelector<HTMLTextAreaElement>("#agent-composer-input")!;
const status = () => document.querySelector(".ks-capture-feedback")?.textContent;
function update(patch: Partial<RuntimeSnapshot> = {}) {
  wb.SNAP = { ...wb.SNAP!, ...patch };
  organizerStore.setState({ project: captureScope(wb.SNAP) });
  hudStore.getState().setSnapshot(wb.SNAP);
}

let wired = false;
beforeEach(() => {
  if (!wired) {
    wireGlobalShortcuts();
    wired = true;
  }
  document.body.innerHTML = `
    <div id="ks-react-portal"></div>
    <div class="topbar-right"><div id="organizer-status-host" data-react-island="organizer-status"></div></div>
    <div id="agent-panel-view" data-byok-ready="false">
      <div id="capture-host" data-react-island="capture"></div>
      <textarea id="agent-composer-input" disabled></textarea>
    </div>`;
  wb.currentLang = "zh";
  wb.activeStageMode = "preview";
  wb.rightPanelView = "agent";
  update({
    active_project_id: "a", active_project_root: "/projects/a", active_branch_id: "main",
    has_active_project: true, active_file_path: "sources/a.md", projects: [], vault_files: [],
    overview: { recent_mutations: [] }, entity_names: [],
    scene: { nodes: [{ node_id: "a", branch_id: "main", content: "Reason A" }], edges: [] },
  } as unknown as RuntimeSnapshot);
  render(<CaptureIsland />);
});

afterEach(() => {
  cleanup();
  dialogStore.getState().closeAll();
  organizerStore.setState(organizerStore.getInitialState(), true);
  captureStore.setState(captureStore.getInitialState(), true);
  hudStore.setState({ snapshot: null });
  resetAgentSessionFeedsForTest();
  wb.agentChatHistory = [];
  wb.agentPinnedContext = [];
  wb.SNAP = null;
  vi.clearAllMocks();
  document.body.replaceChildren();
});

test("offline capture stores the exact text once and can immediately accept another note", async () => {
  const raw = "  /mode @Alice  \n\n  <tag> & #why?  ";
  chat().value = "An unrelated question";
  fireEvent.keyDown(window, { key: "J", ctrlKey: true, shiftKey: true });
  expect(document.activeElement).toBe(input());
  fireEvent.change(input(), { target: { value: raw } });
  fireEvent.keyDown(input(), { key: "Enter", keyCode: 229 });
  fireEvent.keyDown(input(), { key: "Enter", shiftKey: true });
  expect(saveCapture).not.toHaveBeenCalled();
  let finish!: (value: string) => void;
  vi.mocked(saveCapture).mockReturnValueOnce(new Promise<string>(resolve => { finish = resolve; }));
  fireEvent.keyDown(input(), { key: "Enter" });
  fireEvent.keyDown(input(), { key: "Enter" });
  expect(saveCapture).toHaveBeenCalledExactlyOnceWith(raw);
  expect(input().value).toBe(raw);
  await act(async () => finish("sources/Inbox/one.md"));
  expect(input().value).toBe("");
  expect(status()).toContain("Inbox/one.md");
  fireEvent.change(input(), { target: { value: "Second" } });
  expect(status()).not.toContain("已保存");
  vi.mocked(saveCapture).mockResolvedValueOnce("sources/Inbox/two.md");
  await act(async () => element("capture-save").click());
  expect(saveCapture).toHaveBeenCalledTimes(2);
  expect(document.querySelectorAll(".ks-capture-entry")).toHaveLength(2);
  expect(chat().value).toBe("An unrelated question");
  expect(wb.agentChatHistory).toHaveLength(0);
});

test("a failed write keeps the draft, and late receipts never clear another project's text", async () => {
  fireEvent.click(element("capture-mode-note"));
  fireEvent.change(input(), { target: { value: "Private A" } });
  vi.mocked(saveCapture).mockRejectedValueOnce(new Error("Disk full"));
  await act(async () => element("capture-save").click());
  expect(status()).toContain("Disk full");
  expect(input().value).toBe("Private A");
  let finish!: (value: string) => void;
  vi.mocked(saveCapture).mockReturnValueOnce(new Promise<string>(resolve => { finish = resolve; }));
  fireEvent.click(element("capture-save"));
  act(() => update({ active_project_root: "/projects/b" }));
  expect(input()).toBeNull();
  fireEvent.click(element("capture-mode-note"));
  expect(input().value).toBe("");
  fireEvent.change(input(), { target: { value: "Private B" } });
  await act(async () => finish("sources/Inbox/private.md"));
  expect(input().value).toBe("Private B");
  expect(element("capture-host").textContent).not.toContain("Private A");
  act(() => update({ active_branch_id: "what-if/another" }));
  fireEvent.click(element("capture-mode-note"));
  expect(input()).toBeNull();
  act(() => update({ active_branch_id: "main" }));
  expect(input().value).toBe("Private B");
});

test("a canvas discussion returns to Chat and retains both drafts", () => {
  chat().disabled = false;
  chat().value = "Question";
  fireEvent.click(element("capture-mode-note"));
  fireEvent.change(input(), { target: { value: "Keep my note" } });
  act(() => discussNodesWithAgent(["a"]));
  expect(input()).toBeNull();
  expect(chat().value).toBe("Question");
  fireEvent.click(element("capture-mode-note"));
  expect(input().value).toBe("Keep my note");
  expect(saveCapture).not.toHaveBeenCalled();
});

test("saving one message omits private reasoning, references and other transcript text", async () => {
  const feed = document.createElement("div");
  feed.id = "agent-chat-feed";
  document.body.appendChild(feed);
  syncAgentProjectScope();
  wb.agentChatHistory = buildFeedFromTranscript([
    { role: "user", content: "a < b" },
    { role: "assistant", content: [{ type: "thinking", thinking: "secret" }, { type: "text", text: "**OK**" }] },
  ]);
  renderAgentChatFeed(true);
  const buttons = [...feed.querySelectorAll<HTMLButtonElement>("[data-capture-message]")];
  expect(buttons).toHaveLength(2);
  vi.mocked(saveCapture).mockResolvedValue("sources/Inbox/msg.md");
  for (const target of buttons) await act(async () => onAgentFeedClick({ target } as unknown as MouseEvent));
  expect(vi.mocked(saveCapture).mock.calls).toEqual([["a < b"], ["**OK**"]]);
});

test("directory changes work without a model, while model consent is explicit and scope-bound", async () => {
  fireEvent.click(element("organizer-settings"));
  expect(dialogStore.getState().hasOpenDialog()).toBe(true);
  fireEvent.click(element("organizer-enable"));
  expect(element("organizer-enable").getAttribute("aria-checked")).toBe("false");
  const folder = element("organizer-folder");
  for (const value of ["../private", "foo/#bad", 'bad"name', " .work", "notes/", "work/dist", "node_modules/a", "target"]) {
    fireEvent.change(folder, { target: { value } });
    expect(element("organizer-apply").disabled).toBe(true);
  }
  fireEvent.change(folder, { target: { value: "读书/周会" } });
  await act(async () => element("organizer-apply").click());
  expect(configureOrganizer).toHaveBeenCalledExactlyOnceWith(false, "读书/周会");
  act(() => organizerStore.setState({ ready: true }));
  fireEvent.click(element("organizer-settings"));
  fireEvent.click(element("organizer-enable"));
  expect(configureOrganizer).toHaveBeenCalledTimes(1);
  act(() => update({ agent_permission: "read_only" }));
  expect(dialogStore.getState().hasOpenDialog()).toBe(false);
  expect(configureOrganizer).toHaveBeenCalledTimes(1);
});

test("granting the whole project takes confirmation and both retries and pausing are explicit", async () => {
  act(() => organizerStore.setState({ ready: true }));
  fireEvent.click(element("organizer-settings"));
  fireEvent.change(element("organizer-folder"), { target: { value: "" } });
  fireEvent.click(element("organizer-enable"));
  expect(element("organizer-apply").textContent).toContain("整个项目");
  expect(configureOrganizer).not.toHaveBeenCalled();
  await act(async () => element("organizer-apply").click());
  expect(configureOrganizer).toHaveBeenCalledExactlyOnceWith(true, "");
  act(() => organizerStore.setState({
    enabled: true, retryable: true, folder: "", review: [{ path: "sources/missing.md", reason: "<b>review</b>" }],
  }));
  fireEvent.click(element("organizer-settings"));
  expect(element("organizer-dialog").textContent).toContain("<b>review</b>");
  expect(retryOrganizer).not.toHaveBeenCalled();
  await act(async () => element("organizer-retry").click());
  expect(retryOrganizer).toHaveBeenCalledOnce();
  fireEvent.click(element("organizer-settings"));
  fireEvent.click(element("organizer-enable"));
  await act(async () => element("organizer-apply").click());
  expect(configureOrganizer).toHaveBeenLastCalledWith(false, "");
});

test("a review draft includes every cited node and direct neighbor without a model turn", () => {
  const path = "sources/Inbox/large.md";
  const ids = Array.from({ length: 22 }, (_, i) => "node" + i);
  const discuss = vi.spyOn(hooks, "discussNodesWithAgent").mockImplementation(() => {});
  act(() => {
    update({ scene: {
      nodes: ids.map(node_id => ({ node_id, branch_id: "main", sources: [path + "#L1"] })),
      edges: [{ source_id: ids[0], target_id: "neighbor", branch_id: "main" }],
    } } as unknown as RuntimeSnapshot);
    organizerStore.setState({ ready: true, enabled: true, review: [{ path, reason: "Review" }] });
  });
  fireEvent.click(element("organizer-settings"));
  expect(element("organizer-dialog").textContent).toContain("该篇全文");
  expect(element("organizer-dialog").textContent).toContain("额外调用模型");
  fireEvent.click(document.querySelector(".ks-review-chat")!);
  expect(discuss).toHaveBeenCalledExactlyOnceWith([...ids, "neighbor"]);
  discuss.mockRestore();
});

test("top-bar progress stays available outside the drawer and opens details without starting work", () => {
  const top = element("top-organizer-status");
  expect(top.closest("#agent-panel-view")).toBeNull();
  expect(top.textContent).toBe("自动整理已关");
  const progress = { phase: "extract" as const, total: 815, extracted: 261, checks: 47, checked: 28, links: 16 };
  act(() => organizerStore.setState({ enabled: true, ready: true, pending: 554, progress }));
  expect(top.textContent).toBe("提取要点 261/815");
  expect(element("organizer-settings").textContent).toBe(top.textContent);
  wb.activeStageMode = "canvas";
  element("agent-panel-view").hidden = true;
  fireEvent.click(top);
  const dialog = element("organizer-dialog");
  expect(dialog.textContent).toContain("跨笔记关联 16 条");
  expect(dialog.textContent).not.toContain("向量");
  expect(dialog.querySelectorAll("progress")).toHaveLength(2);
  expect(dialog.querySelector("progress")?.max).toBe(815);
  expect(dialog.querySelector("progress")?.value).toBe(261);
  act(() => organizerStore.setState({
    progress: { ...progress, phase: "scan", extracted: 815, checks: 0, checked: 0, links: 0 },
  }));
  expect(top.textContent).toBe("正在查找关联");
  expect(dialog.textContent).not.toContain("跨笔记关联 0 条");
  expect(dialog.querySelectorAll("progress")).toHaveLength(1);
  act(() => organizerStore.setState({
    busy: "sources/Inbox/batch-anchor.md",
    progress: { ...progress, phase: "link", extracted: 815, vectors: { indexed: 1187, total: 1649 } },
  }));
  expect(top.textContent).toBe("检查关联 28/47");
  expect(dialog.textContent).not.toContain("batch-anchor.md");
  expect(dialog.textContent).toContain("授权本项目索引原文");
  expect(dialog.querySelectorAll("progress")).toHaveLength(3);
  const finished = { ...progress, extracted: 815, checked: 47 };
  act(() => organizerStore.setState({
    pending: 0, busy: "", progress: { ...finished, phase: "idle", vectors: { indexed: 1187, total: 1649 } },
  }));
  expect(top.textContent).toBe("向量索引 1187/1649");
  act(() => organizerStore.setState({ progress: { ...finished, phase: "waiting" } }));
  expect(top.textContent).toBe("等待处理");
  expect(dialog.textContent).not.toContain("向量");
  act(() => organizerStore.setState({ progress: { ...finished, phase: "idle" } }));
  expect(top.textContent).toBe("整理就绪");
  expect(top.dataset.tone).toBe("active");
  act(() => organizerStore.setState({ review: [{ path: "note.md", reason: "review" }] }));
  expect(top.dataset.tone).toBe("warning");
  expect(top.textContent).toBe("待复核 1 项");
  act(() => update({ active_branch_id: "what-if/other" }));
  expect(element("organizer-dialog")).toBeNull();
  expect(element("top-organizer-status").disabled).toBe(true);
  expect(configureOrganizer).not.toHaveBeenCalled();
  expect(retryOrganizer).not.toHaveBeenCalled();
});

test("grant renewal is visible in the top bar and still requires explicit consent", () => {
  act(() => organizerStore.setState({ ready: true, enabled: false, reauthorize: true }));
  const top = element("top-organizer-status");
  expect(top.textContent).toBe("请重新授权");
  fireEvent.click(top);
  expect(element("organizer-dialog").textContent).toContain("重新授权后继续");
  expect(element("organizer-apply").disabled).toBe(true);
  expect(configureOrganizer).not.toHaveBeenCalled();
});

test("narrow top bars keep the status and its full accessible name, restoring labels when space returns", () => {
  cleanup();
  const host = element("organizer-status-host");
  const bar = host.parentElement!;
  let resize!: () => void;
  let left = 195;
  const positions: Record<string, number> = { full: 90, compact: 120, short: 145, phase: 180, icons: 200 };
  bar.getBoundingClientRect = () => ({ left, width: 230 }) as DOMRect;
  host.getBoundingClientRect = () => ({ left: positions[bar.dataset.topbarDensity!] }) as DOMRect;
  vi.stubGlobal("ResizeObserver", class {
    onResize: () => void;
    constructor(onResize: () => void) { this.onResize = onResize; }
    observe(target: Element) { if (target === bar) resize = this.onResize; }
    disconnect() {}
  });
  try {
    const progress = { phase: "link" as const, total: 100, extracted: 100, checks: 1024, checked: 85, links: 21 };
    organizerStore.setState({ enabled: true, ready: true, progress });
    const view = render(<CaptureIsland />);
    const button = element("top-organizer-status");
    expect(bar.dataset.topbarDensity).toBe("icons");
    expect(button.getAttribute("aria-label")).toContain("检查关联 85/1024");
    expect(button.title).toBe(button.getAttribute("aria-label"));
    left = 165;
    resize();
    expect(bar.dataset.topbarDensity).toBe("phase");
    left = 80;
    resize();
    expect(bar.dataset.topbarDensity).toBe("full");
    view.unmount();
    expect(bar.dataset.topbarDensity).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
  }
});
