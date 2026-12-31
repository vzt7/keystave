import "../../testEffortCatalog.ts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { getEffort, setEffort } from "../../reasoningEffort.ts";
import { discussNodesWithAgent, onAgentFeedClick } from "../agent/agentFeedActions.ts";
import { renderAgentChatFeed, resetAgentSessionFeedsForTest, syncAgentProjectScope } from "../agent/agentRender.ts";
import { buildFeedFromTranscript } from "../agent/agentTranscriptFeed.ts";
import { captureScope, captureStore, modelIdentity } from "../agent/captureStore.ts";
import { acknowledgeReview, configureOrganizer, enqueueManual, setCaptureFolder, pauseOrganizer, organizerStore, readReviewPage, readReviewPassages, resolveCause, retryOrganizer, saveCapture } from "../agent/organizer.ts";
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
  resolveCause: vi.fn(),
  readReviewPage: vi.fn(),
  readReviewPassages: vi.fn(async () => ({ quotes: {}, changes: [], complete: true })),
  saveCapture: vi.fn(),
  configureOrganizer: vi.fn(),
  enqueueManual: vi.fn(),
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
    <nav id="ks-ribbon">
      <div id="organizer-status-host" data-react-island="organizer-status"></div>
      <div id="ribbon-settings-btn"></div>
    </nav>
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
  renderAgentChatFeed(true);
  expect(feed.querySelectorAll("[data-open-note]")).toHaveLength(2);
  expect(feed.querySelector("[data-open-note]")?.getAttribute("title")).toBe("sources/Inbox/msg.md");
  await act(async () => onAgentFeedClick({ target: buttons[1] } as unknown as MouseEvent));
  expect(saveCapture).toHaveBeenCalledTimes(2);
  const copy = feed.querySelector("[data-save-copy]")!;
  await act(async () => onAgentFeedClick({ target: copy } as unknown as MouseEvent));
  expect(saveCapture).toHaveBeenCalledTimes(3);
});

const folder = (name: string) => document.querySelector<HTMLInputElement>('.ks-folder-tree input[value="' + name + '"]')!;

test("a lone Inbox has a compact scope and an installed E5 stays separate from Agent setup", async () => {
  vi.stubGlobal("__TAURI__", { core: { invoke: vi.fn(async () => ({ model: "ready", allowed: false })) } });
  await act(async () => element("top-organizer-status").click());
  const dialog = element("organizer-dialog");
  expect(folder("Inbox").checked).toBe(true);
  expect(dialog.querySelector(".ks-folder-search")).toBeNull();
  expect(dialog.querySelector(".ks-org-scope [role=status]")?.textContent).toContain("暂无 .md 笔记");
  const matching = dialog.querySelector(".ks-org-matching")!;
  expect(matching.querySelector("[role=status]")?.textContent).toContain("已安装");
  expect(matching.textContent).toContain("离线匹配");
  expect(matching.querySelector("[data-embedding-action]")).toBeNull();
  const footer = dialog.querySelector("[data-slot=dialog-footer]")!;
  expect(footer.textContent).toContain("配置 Agent 语言模型");
  expect(footer.textContent).not.toContain("高危操作确认");
  fireEvent.click(folder("Inbox"));
  expect(dialog.querySelector(".ks-org-scope [role=status]")?.textContent).toContain("请至少选择");
  expect(configureOrganizer).not.toHaveBeenCalled();
});

test("the scope count tracks a single note and the entire project", async () => {
  wb.currentLang = "en";
  act(() => update({
    vault_files: [{ rel_path: "sources/Inbox/first.md" }, { rel_path: "sources/second.md" },
      { rel_path: "sources/Inbox/notes.txt" }, { rel_path: "sources/root.markdown" }],
  } as RuntimeSnapshot));
  await act(async () => element("top-organizer-status").click());
  const summary = element("organizer-dialog").querySelector(".ks-org-scope [role=status]")!;
  expect(summary.textContent).toBe("1 note selected");
  expect(element("organizer-dialog").textContent).toContain("One additional .markdown or .txt file");
  fireEvent.click(element("organizer-all"));
  expect(summary.textContent).toBe("2 notes selected");
  expect(element("organizer-dialog").textContent).toContain("2 additional .markdown or .txt files");
});

test("automatic scope explains a manual-only folder and manual selection lists all three formats", async () => {
  act(() => update({
    vault_files: ["sources/root.MD", "sources/Inbox/report.markdown", "sources/Inbox/notes.TXT", "cases/example.md"]
      .map(rel_path => ({ rel_path })),
  } as RuntimeSnapshot));
  await act(async () => element("top-organizer-status").click());
  const dialog = element("organizer-dialog");
  expect(dialog.textContent).toContain("所选范围暂无 .md 笔记");
  expect(dialog.textContent).toContain("另有 2 篇 .markdown 或 .txt 笔记");
  fireEvent.click(element("organizer-all"));
  expect(dialog.textContent).toContain("已选 1 篇");
  fireEvent.click(element("extraction-manual"));
  expect(dialog.textContent).toContain("支持 .md、.markdown 和 .txt");
  expect(dialog.querySelectorAll("input[type=checkbox]")).toHaveLength(3);
  expect(configureOrganizer).not.toHaveBeenCalled();
  expect(enqueueManual).not.toHaveBeenCalled();
});

test("an available Agent model only prompts for missing permissions and multiple folders keep search", () => {
  act(() => update({
    agent_permission: "confirm_writes", source_dirs: ["Inbox", "Research"],
    byok: { byok_configured: true, effective_config: { enabled: true, model: "notes" } },
  } as RuntimeSnapshot));
  fireEvent.click(element("top-organizer-status"));
  const dialog = element("organizer-dialog");
  expect(dialog.querySelector(".ks-folder-search")).not.toBeNull();
  expect(dialog.querySelector("#organizer-selected")).not.toBeNull();
  const footer = dialog.querySelector("[data-slot=dialog-footer]")!;
  expect(footer.textContent).toContain("高危操作确认");
  expect(footer.textContent).toContain("完全自主");
  expect(footer.textContent).not.toContain("语言模型");
  expect(element("organizer-next")).toBeNull();
});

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
  expect(element("organizer-apply").textContent).toBe("暂停自动提炼");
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
  expect(top.dataset.progress).toBe("indeterminate");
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
  expect(top.dataset.progress).toBe("known");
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

test.each([["保留因果", "keep"], ["撤回因果", "withdraw"]])("a pending cause can be inspected, deferred and resolved with %s", async (label, decision) => {
  const review = {
    id: "checked-version", path: "sources/b.md", reason: "#pressure → #stop",
    cause: { id: "pressure", content: "水压下降", sources: ["sources/a.md#L4"] },
    effect: { id: "stop", content: "停机保护", sources: ["sources/b.md#L1-L2"] },
    evidence: "<b>复测排除水压下降</b>",
  };
  act(() => {
    update({ vault_files: [{ rel_path: review.path }, { rel_path: "sources/a.md" }] } as RuntimeSnapshot);
    organizerStore.setState({ enabled: true, ready: true, review: [review] });
  });
  fireEvent.click(element("organizer-settings"));
  fireEvent.click(element("organizer-review"));
  const detail = document.querySelector(".ks-review-item")!;
  for (const text of ["水压下降", "停机保护", "sources/a.md#L4", "sources/b.md#L1-L2", "核对依据", review.evidence]) {
    expect(detail.textContent).toContain(text);
  }
  expect(Array.from(detail.querySelectorAll<HTMLButtonElement>("button.ks-review-source"), button => button.disabled)).toEqual([false, false]);
  expect(detail.querySelector(".ks-review-done")).toBeNull();
  expect(detail.querySelector("b")).toBeNull();
  fireEvent.click(screen.getByText("稍后处理"));
  expect(resolveCause).not.toHaveBeenCalled();
  await act(async () => fireEvent.click(element("organizer-review")));
  await act(async () => fireEvent.click(screen.getByText(label)));
  expect(resolveCause).toHaveBeenCalledExactlyOnceWith(review.id, decision);
  expect(acknowledgeReview).not.toHaveBeenCalled();
});

test("a correction beyond the first eight citations must load and be confirmed on its own version", async () => {
  const change = "sources/z.md#L20";
  const original = "sources/a.md#L1";
  const cause = { id: "a", content: "断电", sources: [original] };
  const effect = { id: "b", content: "报警", sources: Array.from({ length: 9 }, (_, i) => `sources/${i}.md#L1`) };
  const item = { id: "v1", path: "sources/a.md", reason: "check", cause, effect };
  const data = { quotes: { [change]: "断电与报警无关。" }, changes: [change], complete: true };
  vi.mocked(readReviewPassages).mockResolvedValueOnce(data).mockResolvedValueOnce({ ...data, complete: false });
  act(() => organizerStore.setState({ ready: true, review: [item] }));
  fireEvent.click(element("organizer-settings"));
  fireEvent.click(element("organizer-review"));
  expect(screen.getByText("保留因果").closest("button")!.disabled).toBe(true);
  await screen.findByText("断电与报警无关。");
  expect(document.querySelector(".ks-review-source")?.textContent).toContain(change);
  fireEvent.click(screen.getByText("保留因果"));
  expect(resolveCause).not.toHaveBeenCalled();
  expect(screen.getByText("已核对，仍然保留")).toBeTruthy();
  await act(async () => organizerStore.setState({ review: [{ ...item, id: "v2" }] }));
  expect(screen.queryByText("已核对，仍然保留")).toBeNull();
  expect(await screen.findByText(/请对照更正和原始记录/)).toBeTruthy();
  expect(screen.getByText("保留因果").closest("button")!.disabled).toBe(true);
  expect(resolveCause).not.toHaveBeenCalled();
});

test("a separately located supporting statement stays visible beside both observations", async () => {
  const cause = { id: "a", content: "断电", sources: ["sources/a.md#L1"] };
  const effect = { id: "b", content: "报警", sources: ["sources/b.md#L1"] };
  const statement = "sources/b.md#L4";
  const quotes = { [statement]: "巡检记录。".repeat(45) + "断电导致报警。" };
  vi.mocked(readReviewPassages).mockResolvedValueOnce({ quotes, changes: [], complete: true });
  act(() => organizerStore.setState({ ready: true, review: [{ id: "v1", path: "sources/b.md", reason: "check", cause, effect }] }));
  fireEvent.click(element("organizer-settings"));
  fireEvent.click(element("organizer-review"));
  await screen.findByText(quotes[statement]);
  expect(screen.getByText(statement)).toBeTruthy();
  expect(screen.getByText("补录")).toBeTruthy();
  expect(document.querySelectorAll(".ks-review-source")).toHaveLength(3);
  expect(screen.getByText("保留因果").closest("button")!.disabled).toBe(false);
});

test("reviewing a blocked link shows each saved passage once and explains the missing action", async () => {
  const source = "sources/现场 记录.md#L81";
  const cause = { id: "a", content: "断电", sources: [source] };
  const effect = { id: "b", content: "报警", sources: [source] };
  const finding = { path: "sources/现场 记录.md", reason: "check", cause, effect, id: null };
  vi.mocked(readReviewPassages).mockResolvedValueOnce({ quotes: { [source]: "<b>现场记录</b>断电引发报警" }, changes: [], complete: true });
  act(() => organizerStore.setState({ ready: true, review: [{ ...finding, unavailable: "busy" }] }));
  fireEvent.click(element("organizer-settings"));
  await act(async () => fireEvent.click(element("organizer-review")));
  expect(screen.getByText(/等当前任务结束/)).toBeTruthy();
  expect(screen.getByText("<b>现场记录</b>断电引发报警")).toBeTruthy();
  expect(document.querySelectorAll(".ks-review-source")).toHaveLength(1);
  expect(screen.queryByText("保留因果")).toBeNull();
  act(() => organizerStore.setState({ review: [{ ...finding, unavailable: "unverified" }] }));
  expect(screen.getByText(/尚未核实最新原文/)).toBeTruthy();
  expect(readReviewPassages).toHaveBeenCalledExactlyOnceWith("check", null, 0);
  expect(resolveCause).not.toHaveBeenCalled();
});

test.each([["确认接续", "connect"], ["不接续", "reject"]])("a suggested connection shows the shared event before %s", async (label, decision) => {
  const review = {
    id: "join", path: "sources/b.md", reason: "#pressure → #stop",
    cause: { id: "pressure", content: "水压下降", sources: ["sources/a.md#L4"] },
    effect: { id: "stop", content: "停机保护", sources: ["sources/b.md#L2"] },
    via: { id: "other", content: "水压下降", sources: ["sources/b.md#L1"] },
  };
  act(() => organizerStore.setState({ enabled: true, ready: true, review: [review] }));
  fireEvent.click(element("organizer-settings"));
  fireEvent.click(element("organizer-review"));
  expect(screen.getByText("sources/b.md#L1")).toBeTruthy();
  expect(screen.queryByText("撤回因果")).toBeNull();
  fireEvent.click(screen.getByText("稍后处理"));
  expect(resolveCause).not.toHaveBeenCalled();
  await act(async () => fireEvent.click(element("organizer-review")));
  await act(async () => fireEvent.click(screen.getByText(label)));
  expect(resolveCause).toHaveBeenCalledExactlyOnceWith("join", decision);
});

test("a disputed handoff can be declined but cannot be confirmed as an ordinary continuation", async () => {
  const change = "sources/b.md#L3";
  const review = {
    id: "join", path: "sources/b.md", reason: "pending",
    cause: { id: "a", content: "停机", sources: ["sources/a.md#L1"] },
    effect: { id: "b", content: "报警", sources: ["sources/b.md#L2"] },
    via: { id: "c", content: "停机", sources: ["sources/b.md#L1"] },
  };
  vi.mocked(readReviewPassages).mockResolvedValueOnce({ quotes: { [change]: "停机与报警无关。" }, changes: [change], complete: true });
  act(() => organizerStore.setState({ ready: true, review: [review] }));
  fireEvent.click(element("organizer-settings"));
  await act(async () => fireEvent.click(element("organizer-review")));
  expect(screen.getByText("停机与报警无关。")).toBeTruthy();
  expect(screen.getByText("确认接续").closest("button")!.disabled).toBe(true);
  await act(async () => fireEvent.click(screen.getByText("不接续")));
  expect(resolveCause).toHaveBeenCalledExactlyOnceWith("join", "reject");
});

test("a one-row last page keeps the total, navigation and explicit selection", async () => {
  act(() => organizerStore.setState({
    enabled: true, ready: true, review_page: 1, review_pages: 2, review_total: 21,
    review: [{ id: "last", path: "sources/end.md", reason: "Last finding" }],
  }));
  fireEvent.click(element("organizer-settings"));
  fireEvent.click(element("organizer-review"));
  expect(element("organizer-dialog").textContent).toContain("21");
  expect(document.querySelector(".ks-review-item")).toBeNull();
  expect(document.querySelector(".ks-review-row")?.textContent).toContain("Last finding");
  expect(document.querySelector<HTMLButtonElement>(".ks-org-next")!.disabled).toBe(true);
  await act(async () => document.querySelector<HTMLButtonElement>(".ks-org-prev")!.click());
  expect(readReviewPage).toHaveBeenCalledExactlyOnceWith(0);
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

test("the organizer sits directly above Settings and names its state even when off", () => {
  const button = element("top-organizer-status");
  expect(button.parentElement?.nextElementSibling).toBe(element("ribbon-settings-btn"));
  expect(button.classList.contains("ribbon-icon")).toBe(true);
  expect(button.querySelector('[data-mgc="mgc_inbox_sparkles_line"]')).not.toBeNull();
  expect(button.getAttribute("aria-label")).toBe("手动提炼，自动提炼已关");
  expect(button.querySelector(".ks-organizer-ring")).toBeNull();
  act(() => organizerStore.setState({ enabled: true, ready: true }));
  expect(button.getAttribute("aria-label")).toBe("手动提炼，自动提炼已开");
  expect(button.dataset.tone).toBe("active");
  expect(button.querySelector(".ks-organizer-ring")).toBeNull();
});

test("the ribbon reports live phase progress and review together without estimating unknown totals", async () => {
  const button = element("top-organizer-status");
  const progress = { phase: "extract" as const, total: 4, extracted: 1, checks: 0, checked: 0, links: 0 };
  act(() => organizerStore.setState({ enabled: true, ready: true, progress }));
  const arc = () => button.querySelector(".ks-organizer-ring circle:last-child");
  expect(arc()?.getAttribute("stroke-dashoffset")).toBe("75");
  act(() => button.focus());
  const tip = await screen.findByRole("tooltip");
  expect(tip.closest("#ks-react-portal")).not.toBeNull();
  expect(tip.textContent).toContain("提炼进度");
  expect(tip.textContent).not.toContain("·");
  expect(tip.textContent).toContain("25%");
  expect(tip.querySelector("progress")?.max).toBe(4);
  act(() => organizerStore.setState({
    review: [{ path: "a.md", reason: "review" }],
    progress: { ...progress, phase: "link", checked: 2, checks: 3 },
  }));
  expect(button.dataset.tone).toBe("warning");
  expect(button.getAttribute("aria-label")).toBe("提炼进度，检查关联 2/3，待复核 1 项");
  expect(tip.textContent).toContain("66%");
  expect(tip.textContent).toContain("待复核 1 项");
  expect(tip.querySelector("progress")?.value).toBe(2);
  act(() => organizerStore.setState({ progress: { ...progress, phase: "link" } }));
  expect(button.dataset.progress).toBe("indeterminate");
  expect(tip.querySelector("progress")).toBeNull();
  expect(tip.textContent).not.toMatch(/%|0\/0/);
  act(() => organizerStore.setState({ progress: { ...progress, phase: "waiting" }, review: [] }));
  expect(arc()).toBeNull();
  expect(button.textContent).toBe("等待处理");
  expect(configureOrganizer).not.toHaveBeenCalled();
  expect(retryOrganizer).not.toHaveBeenCalled();
});

test("ribbon progress stays available outside the drawer and opens details without starting work", () => {
  const top = element("top-organizer-status");
  expect(top.closest("#agent-panel-view")).toBeNull();
  expect(top.textContent).toBe("自动提炼已关");
  const progress = { phase: "extract" as const, total: 815, extracted: 261, checks: 47, checked: 28, links: 16 };
  act(() => organizerStore.setState({ enabled: true, ready: true, pending: 554, progress }));
  expect(top.textContent).toBe("提炼要点 261/815");
  expect(element("organizer-settings").textContent).toBe(top.textContent);
  wb.activeStageMode = "canvas";
  element("agent-panel-view").hidden = true;
  fireEvent.click(top);
  const dialog = element("organizer-dialog");
  expect(dialog.textContent).toContain("跨笔记关联 16 条");
  expect(dialog.textContent).not.toContain("向量");
  expect(dialog.querySelectorAll("progress")).toHaveLength(1);
  expect(dialog.querySelector("progress")?.max).toBe(815);
  expect(dialog.querySelector("progress")?.value).toBe(261);
  act(() => organizerStore.setState({
    progress: { ...progress, phase: "scan", extracted: 815, checks: 0, checked: 0, links: 0 },
  }));
  expect(top.textContent).toBe("正在查找关联");
  expect(dialog.textContent).not.toContain("跨笔记关联 0 条");
  expect(dialog.querySelector("progress")).toBeNull();
  act(() => organizerStore.setState({
    retrieval: "plugin", busy: "sources/Inbox/batch-anchor.md",
    progress: { ...progress, phase: "link", extracted: 815, vectors: { indexed: 1187, total: 1649 } },
  }));
  expect(top.textContent).toBe("检查关联 28/47");
  expect(dialog.textContent).not.toContain("batch-anchor.md");
  expect(dialog.textContent).toContain("插件已索引要点");
  expect(dialog.querySelectorAll("progress")).toHaveLength(1);
  expect(dialog.querySelector("progress")?.max).toBe(47);
  expect(dialog.querySelector("progress")?.value).toBe(28);
  expect(dialog.textContent).toContain("1,187 / 1,649");
  fireEvent.click(element("organizer-edit"));
  fireEvent.click(element("organizer-all"));
  expect(element("organizer-next").disabled).toBe(true);
  expect(dialog.textContent).toContain("请先启用「语义向量召回」");
  fireEvent.click(element("organizer-back"));
  const finished = { ...progress, extracted: 815, checked: 47 };
  act(() => organizerStore.setState({
    pending: 0, busy: "", progress: { ...finished, phase: "idle", vectors: { indexed: 1187, total: 1649 } },
  }));
  expect(top.textContent).toBe("提炼就绪");
  expect(dialog.textContent).toContain("可在插件设置里更新索引");
  act(() => organizerStore.setState({ progress: { ...finished, phase: "waiting" } }));
  expect(top.textContent).toBe("等待处理");
  expect(dialog.textContent).not.toContain("向量");
  act(() => organizerStore.setState({ checkpoint_pending: true }));
  expect(top.dataset.tone).toBe("warning");
  expect(top.textContent).toBe("结果已保存，进度待同步");
  expect(dialog.textContent).toContain(top.textContent);
  act(() => organizerStore.setState({ checkpoint_pending: false, progress: { ...finished, phase: "idle" } }));
  expect(top.textContent).toBe("提炼就绪");
  expect(dialog.textContent).toContain("已提炼 815 篇笔记");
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

test("grant renewal is visible in the ribbon and still requires explicit consent", () => {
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

test("manual and automatic extraction share one effort control without changing chat or starting work", async () => {
  const provider = "openai", model = "gpt-5.2";
  act(() => {
    update({ byok: { byok_configured: true, effective_config: { enabled: true, provider, model } } } as RuntimeSnapshot);
    setEffort(provider, model, "chat", "low");
  });
  async function chooseEffort(name: string) {
    fireEvent.click(element("organizer-effort"));
    const option = await screen.findByRole("option", { name });
    expect(screen.getByText("手动与自动提炼共用")).toBeTruthy();
    fireEvent.pointerDown(option);
    fireEvent.mouseUp(option);
    fireEvent.click(option);
  }
  try {
    fireEvent.click(element("top-organizer-status"));
    expect(element("organizer-effort").textContent).toContain("默认");
    await chooseEffort("高");
    expect(getEffort(provider, model, "extract")).toBe("high");
    fireEvent.click(element("extraction-manual"));
    expect(element("organizer-effort").textContent).toContain("高");
    act(() => setEffort(provider, model, "extract", "medium"));
    expect(element("organizer-effort").textContent).toContain("中");
    await chooseEffort("默认");
    fireEvent.click(element("extraction-auto"));
    expect(getEffort(provider, model, "extract")).toBeNull();
    expect(getEffort(provider, model, "chat")).toBe("low");
    expect(enqueueManual).not.toHaveBeenCalled();
    expect(configureOrganizer).not.toHaveBeenCalled();
  } finally {
    act(() => {
      setEffort(provider, model, "chat", null);
      setEffort(provider, model, "extract", null);
    });
  }
});

test("extraction hides effort for unavailable or unrecognized models", () => {
  for (const [model, enabled] of [["gpt-5.2", false], ["local-assistant", true]] as const) {
    act(() => update({ byok: {
      byok_configured: enabled, effective_config: { enabled, provider: "openai", model },
    } } as RuntimeSnapshot));
    fireEvent.click(element("top-organizer-status"));
    expect(element("organizer-dialog")).not.toBeNull();
    expect(element("organizer-effort")).toBeNull();
    fireEvent.click(element("extraction-manual"));
    expect(element("organizer-effort")).toBeNull();
    fireEvent.click(document.querySelector("#organizer-dialog [data-slot=dialog-close]")!);
  }
});

test("manual extraction joins the visible queue only after confirmation and keeps the current job", async () => {
  const path = "sources/Inbox/plan.md";
  act(() => {
    update({
      vault_files: [{ rel_path: path, title: "Report" }, { rel_path: "sources/research.md" }, { rel_path: "cases/private.md" }],
      byok: { byok_configured: true, effective_config: { enabled: true, model: "assistant" } },
    } as RuntimeSnapshot);
    organizerStore.setState({
      enabled: true, ready: true, busy: path,
      progress: { phase: "extract", extracted: 2, total: 3, checked: 0, checks: 0, links: 0 },
    });
  });
  fireEvent.click(element("capture-mode-note"));
  fireEvent.click(element("top-organizer-status"));
  const dialog = element("organizer-dialog");
  expect(dialog.querySelector('[data-slot="tab-slider"]')).not.toBeNull();
  expect(element("extraction-auto").getAttribute("aria-selected")).toBe("true");
  fireEvent.click(element("extraction-manual"));
  expect(element("organizer-progress").textContent).toContain("2 / 3");
  expect(dialog.querySelectorAll("input[type=checkbox]")).toHaveLength(2);
  expect(element("extraction-preview").disabled).toBe(true);
  fireEvent.change(dialog.querySelector("input[type=search]")!, { target: { value: "report" } });
  expect(dialog.querySelectorAll("input[type=checkbox]")).toHaveLength(1);
  fireEvent.click(folder(path));
  expect(dialog.textContent).toContain("自动跳过");
  fireEvent.click(element("extraction-preview"));
  expect(dialog.textContent).toContain("笔记全文");
  expect(dialog.textContent).toContain("按主题写入");
  expect(dialog.textContent).toContain(path);
  expect(dialog.textContent).not.toContain("research.md");
  expect(enqueueManual).not.toHaveBeenCalled();
  vi.mocked(enqueueManual).mockRejectedValueOnce(new Error("Unavailable"));
  await act(async () => element("extraction-send").click());
  expect(dialog.querySelector("[role=alert]")?.textContent).toBe("Unavailable");
  await act(async () => element("extraction-send").click());
  expect(enqueueManual).toHaveBeenLastCalledWith([path]);
  expect(configureOrganizer).not.toHaveBeenCalled();
  expect(pauseOrganizer).not.toHaveBeenCalled();
  expect(dialog.querySelectorAll("progress")).toHaveLength(1);
  expect(element("organizer-progress").textContent).toContain("plan.md");
  expect(input()).not.toBeNull();
});

test("manual requests keep their meter, retry and result visible with automatic extraction off", async () => {
  const path = "sources/selected.txt";
  const progress = { phase: "extract" as const, extracted: 0, total: 1, checked: 0, checks: 0, links: 0 };
  act(() => {
    update({
      vault_files: [{ rel_path: path }, { rel_path: "sources/not-selected.md" }], agent_permission: "confirm_writes",
      byok: { byok_configured: true, effective_config: { enabled: true, model: "assistant" } },
    } as RuntimeSnapshot);
    organizerStore.setState({ manualReady: true });
    dialogStore.setState({ organizer: { scope: captureScope(wb.SNAP), model: modelIdentity(wb.SNAP), selected: [path] } });
  });
  expect(folder(path).checked).toBe(true);
  expect(folder("sources/not-selected.md").checked).toBe(false);
  expect(enqueueManual).not.toHaveBeenCalled();
  fireEvent.click(element("extraction-preview"));
  expect(element("organizer-dialog").textContent).toContain("逐篇确认");
  vi.mocked(enqueueManual).mockImplementationOnce(async () => {
    organizerStore.setState({ manual: 1, busy: path, progress, activity: { started: Date.now(), awaitingApproval: true } });
  });
  await act(async () => element("extraction-send").click());
  expect(enqueueManual).toHaveBeenCalledExactlyOnceWith([path]);
  const top = element("top-organizer-status");
  expect(top.textContent).toBe("提炼要点 0/1");
  expect(top.dataset.progress).toBe("known");
  expect(element("organizer-progress").textContent).toContain("手动优先 1 篇");
  expect(element("organizer-progress").textContent).toContain("等待写入确认");
  expect(element("organizer-dialog").textContent).toContain("自动提炼已关");
  expect(element("organizer-dialog").textContent).not.toContain("自动提炼已开");
  act(() => organizerStore.setState({
    manual: 0, busy: "", activity: undefined, retryable: true, review: [{ path, reason: "Failed" }],
    progress: { ...progress, phase: "idle", failed: 1 },
  }));
  expect(element("organizer-retry")).not.toBeNull();
  act(() => organizerStore.setState({
    retryable: false, review: [], progress: { ...progress, phase: "idle", extracted: 1 },
  }));
  expect(top.textContent).toBe("自动提炼已关");
  fireEvent.click(document.querySelector("#organizer-dialog [data-slot=dialog-close]")!);
  fireEvent.click(top);
  expect(element("organizer-progress").textContent).toContain("已提炼 1 篇笔记");
  expect(configureOrganizer).not.toHaveBeenCalled();
});

test("read-only mode cannot add a manual job", () => {
  const path = "sources/draft.md";
  act(() => update({
    vault_files: [{ rel_path: path }], agent_permission: "read_only",
    byok: { byok_configured: true, effective_config: { enabled: true, model: "assistant" } },
  } as RuntimeSnapshot));
  fireEvent.click(element("organizer-settings"));
  fireEvent.click(element("extraction-manual"));
  fireEvent.click(folder(path));
  expect(element("organizer-dialog").textContent).toContain("只读模式无法提炼");
  expect(element("extraction-preview").disabled).toBe(true);
  expect(enqueueManual).not.toHaveBeenCalled();
});

test("manual confirmation cannot follow a removed source or project switch", () => {
  const action = vi.spyOn(hooks, "extractBatchSourcesViaAgent").mockResolvedValue(undefined);
  const path = "sources/draft.md";
  try {
    act(() => update({
      vault_files: [{ rel_path: path }],
      byok: { byok_configured: true, effective_config: { enabled: true, model: "assistant" } },
    } as RuntimeSnapshot));
    fireEvent.click(element("organizer-settings"));
    fireEvent.click(element("extraction-manual"));
    fireEvent.click(folder(path));
    fireEvent.click(element("extraction-preview"));
    act(() => update({ vault_files: [] }));
    expect(element("extraction-send").disabled).toBe(true);
    act(() => update({ active_project_root: "/other/root" }));
    expect(element("organizer-dialog")).toBeNull();
    expect(action).not.toHaveBeenCalled();
    expect(enqueueManual).not.toHaveBeenCalled();
    expect(configureOrganizer).not.toHaveBeenCalled();
  } finally {
    action.mockRestore();
  }
});

test("details count processable notes, identify topics, and keep a live clock for a long request", () => {
  vi.useFakeTimers();
  try {
    const started = Date.now();
    const progress = { phase: "extract" as const, total: 55, skipped: 2, extracted: 7, nodes: 309, failed: 1, checked: 0, checks: 0, links: 0 };
    act(() => {
      update({ vault_files: [{ rel_path: "cases/organized-notes.md" }], system_tray: { close_to_tray_enabled: true } } as RuntimeSnapshot);
      organizerStore.setState({
        enabled: true, ready: true, progress, busy: "sources/log.md", activity: { started },
        last: { path: "sources/budget.md", nodes: 4, edges: 2, topics: ["budget", "roadmap"] },
      });
    });
    const top = element("top-organizer-status");
    expect(top.textContent).toBe("提炼要点 7/53");
    fireEvent.click(top);
    const dialog = element("organizer-dialog");
    const summary = element("organizer-progress");
    expect(dialog.textContent).not.toContain("托盘中继续");
    expect(dialog.textContent).not.toContain("organized-notes.md");
    expect(dialog.querySelector('[data-slot="dialog-footer"] button:last-child')?.getAttribute("title")).toContain("托盘中继续");
    expect(summary.textContent).toContain("7 / 53");
    expect(summary.textContent).toContain("跳过 2 篇");
    expect(summary.textContent).toContain("1 篇失败");
    expect(summary.textContent).toContain("309 个节点");
    expect(summary.textContent).toContain("log.md");
    expect(summary.textContent).not.toContain("sources/");
    expect(summary.textContent).not.toContain("budget.md");
    expect(summary.querySelector('[data-slot="extraction-active"] span')?.getAttribute("title")).toBe("sources/log.md");
    expect(summary.querySelector('[data-slot="extraction-last"]')?.getAttribute("title")).toContain("sources/budget.md\n4 个节点，2 条关联");
    expect(summary.textContent).toContain("budget、roadmap");
    expect(summary.textContent).not.toContain("·");
    expect(summary.textContent).toContain("等待模型响应");
    act(() => vi.advanceTimersByTime(181_000));
    expect(summary.textContent).toContain("已用时 03:01");
    act(() => organizerStore.setState({ activity: { started, lastData: Date.now() } }));
    expect(summary.textContent).toContain("正在接收模型回复");
    act(() => vi.advanceTimersByTime(12_000));
    expect(summary.textContent).toContain("已 00:12 未收到新回复");
    act(() => organizerStore.setState({ activity: { started, applying: true } }));
    expect(summary.textContent).toContain("正在写入卷宗");
    act(() => organizerStore.setState({
      progress: { ...progress, phase: "link", checks: 25 }, activity: { started: Date.now(), pairs: 16 },
    }));
    expect(summary.textContent).not.toContain("log.md");
    expect(summary.textContent).toContain("本批检查 16 对要点");
    expect(summary.textContent).toContain("已用时 00:00");
    act(() => update({ system_tray: { close_to_tray_enabled: false } } as RuntimeSnapshot));
    expect(dialog.querySelector('[data-slot="dialog-footer"] button:last-child')?.getAttribute("title")).toContain("关闭主窗口会退出应用");
    act(() => organizerStore.setState({
      busy: "", activity: undefined, progress: { ...progress, retry_at_ms: Date.now() + 30_000 },
    }));
    expect(top.textContent).toBe("等待自动重试");
    expect(summary.textContent).not.toContain("等待自动重试");
    act(() => vi.advanceTimersByTime(5_000));
    expect(summary.textContent).toContain("将在 00:25 后自动重试");
    act(() => vi.advanceTimersByTime(25_000));
    expect(summary.textContent).toContain("即将自动重试");
  } finally {
    vi.useRealTimers();
  }
});

test("the overview omits empty stats and leaves tray and cost disclosures on the approval screen", () => {
  wb.currentLang = "en";
  const empty = { phase: "idle" as const, total: 0, extracted: 0, nodes: 0, checks: 0, checked: 0, links: 0 };
  act(() => organizerStore.setState({ ready: true, enabled: true, progress: empty }));
  fireEvent.click(element("top-organizer-status"));
  const dialog = element("organizer-dialog");
  const progress = element("organizer-progress");
  expect(progress.textContent).toBe("Waiting for new notes");
  act(() => organizerStore.setState({
    progress: { ...empty, phase: "extract", total: 7, model: "missing" },
  }));
  expect(progress.textContent).toContain("0 / 7");
  expect(progress.textContent).not.toContain("E5");
  expect(progress.querySelector("progress")?.getAttribute("aria-label")).toBe("Extracting");
  act(() => organizerStore.setState({
    progress: { ...empty, total: 7, extracted: 7, model: "missing", nodes: 15 },
  }));
  expect(progress.querySelector("progress")).toBeNull();
  expect(progress.textContent).toContain("Extracted 7 notes");
  expect(progress.textContent).toContain("E5");
  expect(dialog.textContent).not.toContain("tray");
  fireEvent.click(element("organizer-edit"));
  fireEvent.click(element("organizer-all"));
  fireEvent.click(element("organizer-next"));
  expect(dialog.textContent).toContain("continues in the tray");
  expect(dialog.textContent).toContain("Charges may apply");
  expect(configureOrganizer).not.toHaveBeenCalled();
});

test("manual extraction can copy only the chosen sources to an external agent without a built-in model", async () => {
  const action = vi.spyOn(hooks, "extractBatchSourcesViaAgent").mockResolvedValue(undefined);
  const writeText = vi.fn().mockRejectedValue(new Error("denied"));
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  try {
    wb.currentLang = "en";
    act(() => update({ vault_files: [{ rel_path: "sources/one.md" }, { rel_path: "sources/two.md" }] } as RuntimeSnapshot));
    fireEvent.click(element("top-organizer-status"));
    fireEvent.click(element("extraction-manual"));
    fireEvent.click(folder("sources/two.md"));
    expect(element("extraction-preview")).toBeNull();
    await act(async () => element("extraction-copy").click());
    const fallback = document.querySelector<HTMLTextAreaElement>("#organizer-dialog textarea")!;
    expect(fallback.value).toBe(writeText.mock.calls[0][0]);
    expect(fallback.value).toContain("sources/two.md");
    expect(fallback.value).not.toContain("sources/one.md");
    fireEvent.click(folder("sources/one.md"));
    expect(document.querySelector("#organizer-dialog textarea")).toBeNull();
    expect(action).not.toHaveBeenCalled();
    expect(enqueueManual).not.toHaveBeenCalled();
    expect(configureOrganizer).not.toHaveBeenCalled();
  } finally {
    action.mockRestore();
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});
