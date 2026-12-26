import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { discussNodesWithAgent, onAgentFeedClick } from "../agent/agentFeedActions.ts";
import { renderAgentChatFeed, resetAgentSessionFeedsForTest, syncAgentProjectScope } from "../agent/agentRender.ts";
import { buildFeedFromTranscript } from "../agent/agentTranscriptFeed.ts";
import { captureScope, captureStore } from "../agent/captureStore.ts";
import { acknowledgeReview, configureOrganizer, setCaptureFolder, pauseOrganizer, organizerStore, retryOrganizer, saveCapture } from "../agent/organizer.ts";
import { embeddingSetupStore } from "../agent/embeddingSetup.ts";
import { dialogStore } from "../core/dialogStore.ts";
import { hooks } from "../core/hooks.ts";
import { hudStore } from "../core/hudStore.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { wireGlobalShortcuts } from "../globalInput.ts";
import { CaptureIsland } from "./CaptureIsland.tsx";

vi.mock("../agent/organizer.ts", async importOriginal => ({
  ...await importOriginal<typeof import("../agent/organizer.ts")>(),
  acknowledgeReview: vi.fn(),
  saveCapture: vi.fn(),
  configureOrganizer: vi.fn(),
  readOrganizerLinks: vi.fn(async () => []),
  setCaptureFolder: vi.fn(),
  pauseOrganizer: vi.fn(),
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
    <div class="topbar-left"><select id="project-select"></select><div id="organizer-status-host" data-react-island="organizer-status"></div></div>
    <div class="topbar-right"><div id="agent-guide-controls"><button></button></div><div id="top-open-target-split"></div></div>
    <div id="agent-panel-view" data-byok-ready="false">
      <div id="capture-host" data-react-island="capture"></div>
      <textarea id="agent-composer-input" disabled></textarea>
    </div>`;
  vi.stubGlobal("__TAURI__", { core: { invoke: vi.fn(async () => ({ model: "missing", allowed: false })) } });
  embeddingSetupStore.setState({ ...embeddingSetupStore.getInitialState(), loaded: true }, true);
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
  vi.unstubAllGlobals();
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

const folder = (name: string) => document.querySelector<HTMLInputElement>('.ks-folder-tree input[value="' + name + '"]')!;

test("directory changes work without a model, while model consent is explicit and scope-bound", async () => {
  fireEvent.click(element("capture-mode-note"));
  fireEvent.click(element("capture-destination"));
  expect(dialogStore.getState().hasOpenDialog()).toBe(true);
  fireEvent.click(element("capture-create"));
  const field = element("capture-folder-input");
  for (const value of ["../private", "foo/#bad", 'bad"name', " .work", "notes/", "work/dist", "node_modules/a", "target"]) {
    fireEvent.change(field, { target: { value } });
    expect(element("capture-rename-confirm").disabled).toBe(true);
  }
  fireEvent.change(field, { target: { value: "读书/周会" } });
  await act(async () => element("capture-rename-confirm").click());
  expect(setCaptureFolder).toHaveBeenCalledExactlyOnceWith("Inbox", "读书/周会", true);
  act(() => organizerStore.setState({ ready: true }));
  fireEvent.click(element("organizer-settings"));
  fireEvent.click(element("organizer-next"));
  act(() => update({ agent_permission: "read_only" }));
  expect(dialogStore.getState().hasOpenDialog()).toBe(false);
  expect(configureOrganizer).not.toHaveBeenCalled();
});

test("granting the whole project takes confirmation and both retries and pausing are explicit", async () => {
  act(() => organizerStore.setState({ ready: true }));
  fireEvent.click(element("organizer-settings"));
  expect(element("organizer-retrieval").textContent).toContain("本地 E5 匹配");
  expect(element("organizer-dialog").querySelector('[data-embedding-action="import"]')).not.toBeNull();
  expect(folder("Inbox").checked).toBe(true);
  fireEvent.click(folder("Inbox"));
  expect(element("organizer-next").disabled).toBe(true);
  expect(element("organizer-dialog").textContent).toContain("请至少选择");
  fireEvent.click(element("organizer-all"));
  fireEvent.click(element("organizer-next"));
  expect(element("organizer-dialog").textContent).toContain("发送全文");
  expect(element("organizer-dialog").textContent).toContain("额外调用模型");
  expect(element("organizer-dialog").textContent).toContain("模型未安装时按关键词查找");
  expect(element("organizer-dialog").textContent).toContain("模型就绪后自动补查");
  expect(element("organizer-apply").textContent).toContain("整个项目");
  expect(configureOrganizer).not.toHaveBeenCalled();
  await act(async () => element("organizer-apply").click());
  expect(configureOrganizer).toHaveBeenCalledExactlyOnceWith({ entire: true, rules: new Map() }, "local");
  act(() => organizerStore.setState({
    enabled: true, retryable: true, folder: "", review: [{ path: "sources/missing.md", reason: "<b>review</b>" }],
  }));
  fireEvent.click(element("organizer-settings"));
  fireEvent.click(element("organizer-review"));
  expect(element("organizer-dialog").textContent).toContain("<b>review</b>");
  expect(retryOrganizer).not.toHaveBeenCalled();
  expect(element("organizer-retry").textContent).toBe("重试失败项");
  await act(async () => element("organizer-retry").click());
  expect(retryOrganizer).toHaveBeenCalledOnce();
  fireEvent.click(element("organizer-settings"));
  fireEvent.click(element("organizer-edit"));
  expect((element("organizer-all") as unknown as HTMLInputElement).checked).toBe(true);
  fireEvent.click(element("organizer-one"));
  expect(folder("Inbox").checked).toBe(true);
  fireEvent.click(element("organizer-pause"));
  expect(element("organizer-apply").textContent).toBe("暂停整理");
  await act(async () => element("organizer-apply").click());
  expect(pauseOrganizer).toHaveBeenCalledOnce();
  expect(configureOrganizer).toHaveBeenCalledTimes(1);
});

test.each([
  ["zh", "独立于插件运行", "检查关联仍由 Agent 负责", "额外调用模型"],
  ["en", "with the plugin off", "Your Agent still extracts points", "additional model calls"],
] as const)("independent E5 setup offers an optional package and discloses Agent calls in %s", (lang, independent, agent, cost) => {
  wb.currentLang = lang;
  act(() => organizerStore.setState({ ready: true }));
  fireEvent.click(element("top-organizer-status"));
  const dialog = element("organizer-dialog");
  expect(dialog.textContent).toContain(independent);
  expect(dialog.querySelector('[data-embedding-action="download"]')).not.toBeNull();
  expect(dialog.querySelector('[data-embedding-action="import"]')).not.toBeNull();
  fireEvent.click(element("organizer-next"));
  expect(dialog.textContent).toContain(agent);
  expect(dialog.textContent).toContain(cost);
  expect(dialog.textContent).not.toContain("Hugging Face");
  expect(configureOrganizer).not.toHaveBeenCalled();
});

test("an explicit keyword preference defaults new projects to keywords and keeps prior grants", async () => {
  const previous = wb.pluginHost;
  wb.pluginHost = {
    getPlugin: () => ({ enabled: false }),
    getPluginSetting: (_id: string, key: string, fallback: unknown) => key === "setupChoice" ? "keywords" : fallback,
  } as unknown as typeof wb.pluginHost;
  try {
    act(() => organizerStore.setState({ ready: true }));
    fireEvent.click(element("top-organizer-status"));
    expect(element("organizer-retrieval").textContent).toBe("仅按关键词");
    fireEvent.click(element("organizer-next"));
    await act(async () => element("organizer-apply").click());
    expect(configureOrganizer).toHaveBeenCalledExactlyOnceWith(expect.anything(), "off");
    act(() => organizerStore.setState({ configured: true, retrieval: "local" }));
    fireEvent.click(element("top-organizer-status"));
    expect(element("organizer-retrieval").textContent).toContain("本地 E5 匹配");
  } finally {
    wb.pluginHost = previous;
  }
});

test("first setup suggests an enabled external provider and leaves earlier matching choices alone", async () => {
  const previous = wb.pluginHost;
  wb.pluginHost = {
    getPlugin: () => ({ enabled: true }),
    getPluginSetting: (_id: string, key: string, fallback: unknown) =>
      key === "provider" ? "ollama" : fallback,
  } as unknown as typeof wb.pluginHost;
  try {
    act(() => organizerStore.setState({ ready: true }));
    fireEvent.click(element("top-organizer-status"));
    expect(element("organizer-retrieval").textContent).toContain("使用语义召回插件");
    fireEvent.click(element("organizer-next"));
    expect(element("organizer-dialog").textContent).toContain("使用插件的图谱索引");
    expect(element("organizer-dialog").textContent).toContain("无需安装本地 E5");
    expect(element("organizer-dialog").textContent).not.toContain("72 MiB");
    expect(configureOrganizer).not.toHaveBeenCalled();
    await act(async () => element("organizer-apply").click());
    expect(configureOrganizer).toHaveBeenCalledExactlyOnceWith(expect.anything(), "plugin");
    act(() => organizerStore.setState({ configured: true, retrieval: "off" }));
    fireEvent.click(element("top-organizer-status"));
    expect(element("organizer-retrieval").textContent).toBe("仅按关键词");
    fireEvent.click(element("organizer-next"));
    expect(element("organizer-dialog").textContent).toContain("按关键词、别名和已有关系查找");
    expect(element("organizer-dialog").textContent).toContain("无需下载语义模型");
    expect(element("organizer-dialog").textContent).not.toContain("72 MiB");
  } finally {
    wb.pluginHost = previous;
  }
});

test("built-in E5 suggests independent matching and keeps a previously selected plugin", async () => {
  const previous = wb.pluginHost;
  wb.pluginHost = {
    getPlugin: () => ({ enabled: true }),
    getPluginSetting: (_id: string, _key: string, fallback: unknown) => fallback,
  } as unknown as typeof wb.pluginHost;
  try {
    act(() => organizerStore.setState({ ready: true, retrieval: "plugin" }));
    fireEvent.click(element("top-organizer-status"));
    expect(element("organizer-retrieval").textContent).toBe("本地 E5 匹配");
    fireEvent.click(element("organizer-next"));
    expect(element("organizer-dialog").textContent).toContain("本机计算向量");
    expect(element("organizer-dialog").textContent).not.toContain("向量服务才会");
    await act(async () => element("organizer-apply").click());
    expect(configureOrganizer).toHaveBeenCalledExactlyOnceWith(expect.anything(), "local");

    act(() => organizerStore.setState({ configured: true, retrieval: "plugin" }));
    fireEvent.click(element("top-organizer-status"));
    expect(element("organizer-retrieval").textContent).toBe("使用语义召回插件");
    expect(element("organizer-dialog").textContent).toContain("共用缓存");
    expect(element("organizer-dialog").textContent).not.toContain("无需安装本地 E5");
  } finally {
    wb.pluginHost = previous;
  }
});

test("background download and automatic fallback do not block work or add review items", async () => {
  const progress = {
    phase: "idle" as const, total: 10, extracted: 10, checks: 4, checked: 4, links: 0,
    model: "downloading" as const, vectors: { indexed: 0, total: 10 },
  };
  const top = element("top-organizer-status");
  act(() => organizerStore.setState({ ready: true, enabled: true, progress }));
  expect(top.textContent).toBe("语义模型下载中");
  fireEvent.click(top);
  const dialog = element("organizer-dialog");
  expect(dialog.textContent).toContain("下载后自动补查");
  expect(dialog.querySelector("progress")).toBeNull();
  expect(element("organizer-retry")).toBeNull();
  act(() => organizerStore.setState({ progress: { ...progress, phase: "link", checked: 3 } }));
  expect(top.textContent).toBe("检查关联 3/4");
  expect(dialog.textContent).toContain("正在下载语义模型");
  const offline = { ...progress, model: "offline" as const };
  act(() => organizerStore.setState({ progress: offline }));
  expect(top.textContent).toBe("按关键词匹配");
  expect(dialog.textContent).toContain("稍后自动重试");
  expect(element("organizer-review")).toBeNull();
  expect(element("organizer-retry").textContent).toBe("重试下载");
  expect(retryOrganizer).not.toHaveBeenCalled();
  act(() => organizerStore.setState({ review: [{ path: "a.md", reason: "review" }], retryable: true }));
  expect(top.textContent).toBe("待复核 1 项");
  expect(element("organizer-retry").textContent).toBe("重试失败项");
  act(() => organizerStore.setState({ progress: { ...progress, phase: "scan", model: undefined }, review: [], retryable: false }));
  expect(top.textContent).toBe("匹配要点 0/10");
  expect(dialog.textContent).not.toContain("下载");
  expect(element("organizer-retry")).toBeNull();
  act(() => organizerStore.setState({ progress: offline }));
  await act(async () => element("organizer-retry").click());
  expect(retryOrganizer).toHaveBeenCalledOnce();
  expect(configureOrganizer).not.toHaveBeenCalled();
});

test("editing a scope can be cancelled without losing findings or sending a request", async () => {
  wb.currentLang = "en";
  const path = "sources/Work/a.md";
  act(() => {
    update({ source_dirs: ["Work", "Study"], byok: { effective_config: { provider: "local", base_url: "http://localhost:11434/api", model: "notes" } } } as RuntimeSnapshot);
    organizerStore.setState({
      ready: true, enabled: true, folder: "Work",
      review: [{ id: "r1", path, reason: "Check the time" }],
    });
  });
  fireEvent.click(element("top-organizer-status"));
  fireEvent.click(element("organizer-edit"));
  fireEvent.click(folder("Study"));
  fireEvent.click(element("organizer-all"));
  fireEvent.click(element("organizer-one"));
  expect(folder("Study").checked).toBe(true);
  fireEvent.click(element("organizer-back"));
  fireEvent.click(element("organizer-review"));
  expect(element("organizer-dialog").textContent).toContain("Check the time");
  expect(acknowledgeReview).not.toHaveBeenCalled();
  fireEvent.click(element("organizer-back"));
  fireEvent.click(element("organizer-edit"));
  expect(folder("Work").checked).toBe(true);
  expect(folder("Study").checked).toBe(false);
  fireEvent.click(folder("Work"));
  fireEvent.click(folder("Study"));
  fireEvent.click(element("organizer-next"));
  expect(element("organizer-dialog").textContent).toContain("notes (localhost:11434)");
  expect(element("organizer-dialog").textContent).toContain("Charges may apply");
  expect(configureOrganizer).not.toHaveBeenCalled();
  expect(element("organizer-apply").textContent).toBe("Allow new scope");
  await act(async () => element("organizer-apply").click());
  expect(configureOrganizer).toHaveBeenCalledExactlyOnceWith({ entire: false, rules: new Map([["Study", true]]) }, "local");
});

test("closing a review leaves it pending, marking it reviewed acknowledges only that finding", async () => {
  act(() => organizerStore.setState({
    enabled: true, ready: true, review: [{ id: "r1", path: "sources/a.md", reason: "Check" }],
  }));
  fireEvent.click(element("organizer-settings"));
  fireEvent.click(element("organizer-review"));
  fireEvent.click(document.querySelector("#organizer-dialog [data-slot=dialog-close]")!);
  expect(acknowledgeReview).not.toHaveBeenCalled();
  fireEvent.click(element("organizer-settings"));
  fireEvent.click(element("organizer-review"));
  await act(async () => document.querySelector<HTMLButtonElement>(".ks-review-done")!.click());
  expect(acknowledgeReview).toHaveBeenCalledExactlyOnceWith("r1");
  expect(configureOrganizer).not.toHaveBeenCalled();
});

test("the review list follows a finding across reordering and back leaves both pending", () => {
  const review = [{ id: "one", path: "sources/a.md", reason: "Date" }, { id: "two", path: "sources/b.md", reason: "Scope" }];
  act(() => organizerStore.setState({ enabled: true, ready: true, review }));
  fireEvent.click(element("organizer-settings"));
  fireEvent.click(element("organizer-review"));
  const items = document.querySelectorAll(".ks-review-row");
  expect(items).toHaveLength(2);
  fireEvent.click(items[1]);
  act(() => organizerStore.setState({ review: [...review].reverse() }));
  expect(document.querySelector(".ks-review-item")?.textContent).toContain("Scope");
  fireEvent.click(element("organizer-back"));
  expect(document.querySelectorAll(".ks-review-row")).toHaveLength(2);
  expect(acknowledgeReview).not.toHaveBeenCalled();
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
  expect(element("organizer-dialog").textContent).not.toContain("额外调用模型");
  expect(element("organizer-apply")).toBeNull();
  expect(element("organizer-one")).toBeNull();
  fireEvent.click(element("organizer-review"));
  expect(document.querySelector(".ks-review-item")!.firstElementChild!.textContent).toBe("Review");
  fireEvent.click(document.querySelector(".ks-review-chat")!);
  expect(discuss).toHaveBeenCalledExactlyOnceWith([...ids, "neighbor"]);
  discuss.mockRestore();
});

test("the organizer ghost button keeps the status label next to the project switcher", () => {
  const top = element("top-organizer-status");
  expect(element("project-select").nextElementSibling).toBe(top.parentElement);
  expect(top.classList.contains("ks-btn")).toBe(true);
  expect(top.querySelector('[data-mgc="mgc_workflow_line"]')).not.toBeNull();
  expect(top.querySelector<HTMLElement>(".ks-organizer-label")!.hidden).toBe(false);
  expect(top.title).toBe("自动整理已关");
  expect(top.getAttribute("aria-label")).toBe(top.title);
  act(() => organizerStore.setState({ enabled: true, ready: true }));
  expect(top.textContent).toBe("自动整理已开");
  expect(top.title).toBe(top.textContent);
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
    retrieval: "plugin", busy: "sources/Inbox/batch-anchor.md",
    progress: { ...progress, phase: "link", extracted: 815, vectors: { indexed: 1187, total: 1649 } },
  }));
  expect(top.textContent).toBe("检查关联 28/47");
  expect(dialog.textContent).not.toContain("batch-anchor.md");
  expect(dialog.textContent).toContain("插件已索引要点");
  expect(dialog.querySelectorAll("progress")).toHaveLength(3);
  fireEvent.click(element("organizer-edit"));
  fireEvent.click(element("organizer-all"));
  expect(element("organizer-next").disabled).toBe(true);
  expect(dialog.textContent).toContain("请先启用「语义向量召回」");
  fireEvent.click(element("organizer-back"));
  const finished = { ...progress, extracted: 815, checked: 47 };
  act(() => organizerStore.setState({
    pending: 0, busy: "", progress: { ...finished, phase: "idle", vectors: { indexed: 1187, total: 1649 } },
  }));
  expect(top.textContent).toBe("整理就绪");
  expect(dialog.textContent).toContain("可在插件设置里更新索引");
  act(() => organizerStore.setState({ progress: { ...finished, phase: "waiting" } }));
  expect(top.textContent).toBe("等待处理");
  expect(dialog.textContent).not.toContain("向量");
  act(() => organizerStore.setState({ progress: { ...finished, phase: "idle" } }));
  expect(top.textContent).toBe("整理就绪");
  expect(dialog.textContent).toContain("已整理 815 篇笔记");
  expect(dialog.querySelectorAll("progress")).toHaveLength(0);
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
  expect(element("organizer-apply")).toBeNull();
  fireEvent.click(element("organizer-next"));
  expect(element("organizer-apply").textContent).toBe("授权并开启");
  expect(element("organizer-dialog").textContent).toContain("额外调用模型");
  expect(configureOrganizer).not.toHaveBeenCalled();
});

test("top bar tracks collapse independently and preserve the full organizer status", () => {
  cleanup();
  const host = element("organizer-status-host");
  const left = host.parentElement!;
  const guide = element("agent-guide-controls");
  const right = guide.parentElement!;
  let resize!: () => void;
  let leftLimit = 160;
  let rightLimit = 80;
  const statusEnds: Record<string, number> = { full: 300, phase: 240, icons: 180, tight: 100 };
  const guideStarts: Record<string, number> = { full: 90, compact: 120, short: 145 };
  left.getBoundingClientRect = () => ({ right: leftLimit }) as DOMRect;
  host.getBoundingClientRect = () => ({ right: statusEnds[left.dataset.topbarDensity!] }) as DOMRect;
  right.getBoundingClientRect = () => ({ left: rightLimit }) as DOMRect;
  guide.getBoundingClientRect = () => ({ left: guideStarts[right.dataset.topbarDensity!] }) as DOMRect;
  vi.stubGlobal("ResizeObserver", class {
    constructor(private onResize: () => void) {}
    observe(target: Element) { if (target === left) resize = this.onResize; }
    disconnect() {}
  });
  const progress = { phase: "link" as const, total: 100, extracted: 100, checks: 1024, checked: 85, links: 21 };
  organizerStore.setState({ enabled: true, ready: true, progress });
  const view = render(<CaptureIsland />);
  const button = element("top-organizer-status");
  expect(left.dataset.topbarDensity).toBe("tight");
  expect(right.dataset.topbarDensity).toBe("full");
  expect(button.getAttribute("aria-label")).toContain("检查关联 85/1024");
  expect(button.title).toBe(button.getAttribute("aria-label"));
  leftLimit = 210;
  resize();
  expect(left.dataset.topbarDensity).toBe("icons");
  leftLimit = 250;
  rightLimit = 100;
  resize();
  expect(left.dataset.topbarDensity).toBe("phase");
  expect(right.dataset.topbarDensity).toBe("compact");
  leftLimit = 350;
  rightLimit = 130;
  resize();
  expect(left.dataset.topbarDensity).toBe("full");
  expect(right.dataset.topbarDensity).toBe("short");
  view.unmount();
  expect(left.dataset.topbarDensity).toBeUndefined();
  expect(right.dataset.topbarDensity).toBeUndefined();
});
