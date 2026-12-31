// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeAgentPopover, openMentionMenu, openSlashMenu, prefillAgentComposer, onAgentComposerInput, onAgentComposerKeydown } from "../agent/agentComposer.ts";
import { piAgentRuntime } from "../agent/agentRuntime.ts";
import { renderAgentContextBar, renderAgentIntentHint } from "../agent/agentRender.ts";
import { resetAgentStoreForTest } from "../agent/agentStore.ts";
import { hudStore } from "../core/hudStore.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import {
  resetEntityAvatarStoreForTest,
  setEntityAvatarSelection,
} from "../sidebar/entityAvatarStore.ts";
import { AgentComposerChromeIsland } from "./AgentComposerChromeIsland.tsx";

function makeSnapshot(): RuntimeSnapshot {
  return {
    active_project_id: "proj-1",
    has_active_project: true,
    active_file_path: "cases/case-1.md",
    active_file_content: "",
    active_branch_id: "main",
    highlighted_entity: null,
    scrubber_timestamp: null,
    entity_names: ["Alice"],
    projects: [
      {
        project_id: "proj-1",
        name: "Demo",
        root_path: "/tmp/demo",
        mode: "decision_os",
        case_count: 1,
      },
    ],
    vault_files: [{ id: "case-1", rel_path: "cases/case-1.md", title: "Case One", kind: "case" }],
    scene: {
      nodes: [
        {
          node_id: "#f-1",
          case_id: "case-1",
          branch_id: "main",
          node_type: "fact",
          status: "active",
          content: "Observed latency spike",
          line_number: 1,
          layer: 1,
          x: 0,
          y: 0,
          z: 0,
        },
      ],
      edges: [],
      entity_ribbons: [],
    },
    overview: {
      active_nodes: 1,
      stale_nodes: 0,
      falsified_nodes: 0,
      recent_mutations: [],
    },
  } as unknown as RuntimeSnapshot;
}

describe("AgentComposerChromeIsland", () => {
  beforeEach(() => {
    cleanup();
    resetAgentStoreForTest();
    resetEntityAvatarStoreForTest();
    wb.currentLang = "zh";
    wb.agentFollowCanvas = true;
    wb.selectedNodeIds = new Set(["f-1"]);
    wb.focusedNodeId = "f-1";
    wb.agentPinnedContext = [];
    wb.agentDismissedContext = new Set();
    wb.agentContextSignature = "";
    wb.agentIntentOverride = null;
    wb.agentPopoverItems = [];
    wb.SNAP = makeSnapshot();
    hudStore.getState().setLang("zh");
    hudStore.getState().setSnapshot(wb.SNAP);

    document.body.innerHTML = `
      <div class="ap-composer">
        <div class="ap-popover" id="agent-composer-popover" data-react-island="agent-composer-popover"></div>
        <div class="ap-composer-box">
          <div class="ap-context-bar empty" id="agent-context-bar" role="group" data-react-island="agent-context-bar"></div>
          <textarea id="agent-composer-input" rows="1"></textarea>
          <button type="button" id="agent-follow-canvas-btn"></button>
          <span class="ap-intent-hint intent-ask" id="agent-intent-hint" data-react-island="agent-intent-hint"></span>
        </div>
      </div>
    `;
  });

  afterEach(() => {
    closeAgentPopover();
    resetEntityAvatarStoreForTest();
    cleanup();
  });

  it("preserves an existing selection and intent on suggestion, including a multi-line draft", () => {
    const input = document.querySelector<HTMLTextAreaElement>("#agent-composer-input")!;
    input.value = "先核对\n不要修改";
    input.setSelectionRange(1, 3);
    wb.agentIntentOverride = "weave";
    expect(prefillAgentComposer("/mode ", { intentOverride: null })).toBe(false);
    expect([input.value, input.selectionStart, input.selectionEnd]).toEqual(["先核对\n不要修改", 1, 3]);
    expect(wb.agentIntentOverride).toBe("weave");
  });

  it("handles inline CJK references without matching email or stealing modified Enter and Tab", () => {
    render(<AgentComposerChromeIsland />);
    const input = document.querySelector<HTMLTextAreaElement>("#agent-composer-input")!;
    const type = (text: string) => {
      input.value = text;
      input.setSelectionRange(text.length, text.length);
      act(onAgentComposerInput);
    };
    type("mail@Alice");
    expect(wb.agentPopoverItems).toHaveLength(0);
    for (const key of ["Enter", "Tab"]) {
      type("参考@Ali");
      expect(document.getElementById(input.getAttribute("aria-activedescendant")!)?.textContent).toContain("Alice");
      const e = new KeyboardEvent("keydown", { key, shiftKey: true, cancelable: true });
      act(() => onAgentComposerKeydown(e));
      expect(e.defaultPrevented).toBe(false);
      expect(wb.agentPinnedContext).toHaveLength(0);
      expect(input.hasAttribute("aria-activedescendant")).toBe(false);
    }
    type("参考，@Ali");
    act(() => onAgentComposerKeydown(new KeyboardEvent("keydown", { key: "Enter" })));
    expect(input.value).toBe("参考，");
    expect(wb.agentPinnedContext[0].value).toBe("Alice");
  });

  it("filters from the caret when the mention picker was opened from the toolbar", () => {
    render(<AgentComposerChromeIsland />);
    const input = document.querySelector<HTMLTextAreaElement>("#agent-composer-input")!;
    input.value = "请核对交接记录";
    input.setSelectionRange(3, 3);
    act(openMentionMenu);
    act(() => onAgentComposerKeydown(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(input.value).toBe("请核对交接记录");
    act(openMentionMenu);
    input.value = "请核对Ali交接记录";
    input.setSelectionRange(6, 6);
    act(onAgentComposerInput);
    act(() => onAgentComposerKeydown(new KeyboardEvent("keydown", { key: "Tab" })));
    expect(input.value).toBe("请核对交接记录");
    expect(input.selectionStart).toBe(3);
    expect(wb.agentPinnedContext[0].value).toBe("Alice");
  });

  it("renders context chips, removes chips declaratively, switches intent hints, and drives @mention & /slash popovers", () => {
    render(<AgentComposerChromeIsland />);

    act(() => {
      renderAgentContextBar(true);
    });
    const ctxBar = document.getElementById("agent-context-bar")!;
    expect(ctxBar.classList.contains("empty")).toBe(false);
    const nodeChip = ctxBar.querySelector('[data-ctx-key="node:f-1"]')!;
    expect(nodeChip.textContent).toContain("Observed laten…");
    expect(nodeChip.getAttribute("title")).toContain("#f-1");
    expect(nodeChip.getAttribute("title")).toContain("Case One");

    // Removing the followed chip dismisses it and empties the context bar
    act(() => {
      fireEvent.click(ctxBar.querySelector('[data-ctx-remove="node:f-1"]')!);
    });
    expect(ctxBar.classList.contains("empty")).toBe(true);
    expect(ctxBar.querySelector('[data-ctx-key="node:f-1"]')).toBeNull();

    // Typing a slash command opens the slash popover and updates the slash intent hint
    const input = document.getElementById("agent-composer-input") as HTMLTextAreaElement;
    const hint = document.getElementById("agent-intent-hint")!;
    const popover = document.getElementById("agent-composer-popover")!;

    // Default empty input leaves `#agent-intent-hint` strictly `:empty`
    act(() => {
      renderAgentIntentHint();
    });
    expect(hint.childNodes.length).toBe(0);

    input.value = "/onboard";
    input.selectionStart = input.value.length;
    act(() => {
      onAgentComposerInput();
    });
    expect(popover.classList.contains("open")).toBe(true);
    expect(popover.querySelectorAll(".ap-pop-item").length).toBeGreaterThan(0);
    expect(hint.classList.contains("intent-slash")).toBe(true);
    expect(hint.textContent?.trim().length).toBeGreaterThan(0);

    // Typing `@Ali` opens mention popover with strict-XML entity avatar `<img>` and pins entity on mousedown
    input.value = "@Ali";
    input.selectionStart = input.value.length;
    act(() => {
      onAgentComposerInput();
    });
    const entityBtn = popover.querySelector<HTMLButtonElement>(".ap-pop-item");
    expect(entityBtn?.textContent).toContain("@Alice");
    const mentionAvatarImg = entityBtn?.querySelector<HTMLImageElement>("img.ks-entity-avatar-svg");
    expect(mentionAvatarImg).not.toBeNull();
    const mentionAvatarSrc = mentionAvatarImg?.getAttribute("src") ?? "";
    expect(mentionAvatarSrc).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
    const decodedMentionSvg = decodeURIComponent(
      mentionAvatarSrc.slice("data:image/svg+xml;charset=utf-8,".length),
    );
    const mentionRootAttrs = [
      ...(decodedMentionSvg.match(/^<svg\b([^>]*)>/)?.[1] ?? "").matchAll(/\s([a-zA-Z_:][\w:.-]*)=/g),
    ].map((m) => m[1]);
    expect(new Set(mentionRootAttrs).size).toBe(mentionRootAttrs.length);

    act(() => {
      fireEvent.mouseDown(entityBtn!);
    });
    expect(popover.classList.contains("open")).toBe(false);
    const pinnedEntityChip = ctxBar.querySelector<HTMLElement>('[data-ctx-key="entity:Alice"]');
    expect(pinnedEntityChip).not.toBeNull();
    const ctxAvatarImg = pinnedEntityChip?.querySelector<HTMLImageElement>("img.ks-entity-avatar-svg");
    expect(ctxAvatarImg).not.toBeNull();
    expect(ctxAvatarImg?.getAttribute("data-avatar-style")).toBe("dicebear-gaze");

    // Updating the entity's built-in avatar refreshes the context bar chip live
    act(() => {
      setEntityAvatarSelection("proj-1", "Alice", {
        styleId: "voxel-bot",
        presetSeed: "ks-preset-03",
      });
    });
    expect(
      ctxBar
        .querySelector<HTMLImageElement>('[data-ctx-key="entity:Alice"] img.ks-entity-avatar-svg')
        ?.getAttribute("data-avatar-style"),
    ).toBe("dicebear-voxel-bot");

    // Typing a weave statement renders the weave intent hint
    input.value = "- [fact] 2026-05-01 confirmed fix";
    input.selectionStart = input.value.length;
    act(() => {
      onAgentComposerInput();
    });
    expect(hint.classList.contains("intent-weave")).toBe(true);
    expect(hint.textContent).toContain("建议提炼");
    expect(hint.textContent).not.toContain("case-1.md");
  });

  it("keeps / slash command tokens in English under zh UI while keeping descriptions localized", () => {
    render(<AgentComposerChromeIsland />);

    const input = document.getElementById("agent-composer-input") as HTMLTextAreaElement;
    const popover = document.getElementById("agent-composer-popover")!;

    input.value = "/";
    input.selectionStart = 1;
    act(() => {
      onAgentComposerInput();
    });

    const items = Array.from(popover.querySelectorAll<HTMLButtonElement>(".ap-pop-item"));
    const labels = items.map((el) => el.querySelector(".ap-pop-label")?.textContent);
    expect(labels).toEqual([
      "/onboard",
      "/extract",
      "/whatif",
      "/distill",
      "/mode",
    ]);

    const whatifItem = items.find((el) => el.querySelector(".ap-pop-label")?.textContent === "/whatif");
    expect(whatifItem?.querySelector(".ap-pop-desc")?.textContent).toBe("基于假设生成平行推演方案草案（可选填假设）");

    // Alias filtering still matches Chinese aliases while emitting the English token
    input.value = "/推";
    input.selectionStart = input.value.length;
    act(() => {
      onAgentComposerInput();
    });
    const filteredLabels = Array.from(popover.querySelectorAll(".ap-pop-label")).map(
      (el) => el.textContent,
    );
    expect(filteredLabels).toEqual(["/whatif"]);

    act(() => {
      fireEvent.mouseDown(popover.querySelector<HTMLButtonElement>(".ap-pop-item")!);
    });
    expect(input.value).toBe("/whatif ");
  });

  it("keeps the keyboard-selected item visible inside / and @ popovers across ArrowDown, ArrowUp, and wraparound", () => {
    wb.SNAP = {
      ...makeSnapshot(),
      entity_names: ["Alice", "Bob", "Carol", "Dave"],
      vault_files: [
        { id: "case-1", rel_path: "cases/case-1.md", title: "Case One", kind: "case" },
        { id: "case-2", rel_path: "cases/case-2.md", title: "Case Two", kind: "case" },
        { id: "src-1", rel_path: "sources/notes.md", title: "Notes", kind: "source" },
      ],
      scene: {
        nodes: [
          {
            node_id: "#f-1",
            case_id: "case-1",
            branch_id: "main",
            node_type: "fact",
            status: "active",
            content: "Observed latency spike",
            line_number: 1,
            layer: 1,
            x: 0,
            y: 0,
            z: 0,
          },
          {
            node_id: "#d-1",
            case_id: "case-1",
            branch_id: "main",
            node_type: "decision",
            status: "active",
            content: "Enable read quorum",
            line_number: 2,
            layer: 2,
            x: 0,
            y: 0,
            z: 0,
          },
          {
            node_id: "#o-1",
            case_id: "case-2",
            branch_id: "main",
            node_type: "outcome",
            status: "active",
            content: "Tail p99 recovered",
            line_number: 1,
            layer: 3,
            x: 0,
            y: 0,
            z: 0,
          },
        ],
        edges: [],
        entity_ribbons: [],
      },
    } as unknown as RuntimeSnapshot;
    hudStore.getState().setSnapshot(wb.SNAP);

    render(<AgentComposerChromeIsland />);

    const input = document.getElementById("agent-composer-input") as HTMLTextAreaElement;
    const popover = document.getElementById("agent-composer-popover")!;

    const VIEWPORT_HEIGHT = 120;
    const HEADER_OFFSET = 30;
    const ROW_HEIGHT = 34;
    const ROW_STEP = 35;

    popover.style.paddingTop = "4px";
    popover.style.paddingBottom = "4px";
    Object.defineProperty(popover, "clientHeight", { configurable: true, get: () => VIEWPORT_HEIGHT });
    Object.defineProperty(popover, "clientTop", { configurable: true, get: () => 1 });

    const origGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function mockPopoverRect(this: HTMLElement) {
      if (this === popover) {
        return {
          top: 100,
          bottom: 100 + VIEWPORT_HEIGHT + 2,
          left: 0,
          right: 300,
          width: 300,
          height: VIEWPORT_HEIGHT + 2,
          x: 0,
          y: 100,
          toJSON() {
            return {};
          },
        } as DOMRect;
      }
      if (this.classList?.contains("ap-pop-item")) {
        const idx = Number(this.dataset.popIdx ?? 0);
        const itemTop = HEADER_OFFSET + idx * ROW_STEP;
        const viewportTop = 101 + itemTop - popover.scrollTop;
        return {
          top: viewportTop,
          bottom: viewportTop + ROW_HEIGHT,
          left: 4,
          right: 296,
          width: 292,
          height: ROW_HEIGHT,
          x: 4,
          y: viewportTop,
          toJSON() {
            return {};
          },
        } as DOMRect;
      }
      return origGetBoundingClientRect.call(this);
    };

    const assertActiveInViewport = (expectedIdx: number) => {
      const active = popover.querySelector<HTMLElement>(".ap-pop-item.active");
      expect(active?.dataset.popIdx).toBe(String(expectedIdx));
      const itemTop = HEADER_OFFSET + expectedIdx * ROW_STEP;
      const itemBottom = itemTop + ROW_HEIGHT;
      expect(itemTop).toBeGreaterThanOrEqual(popover.scrollTop);
      expect(itemBottom).toBeLessThanOrEqual(popover.scrollTop + VIEWPORT_HEIGHT);
    };

    const pressKey = (key: "ArrowDown" | "ArrowUp") => {
      act(() => {
        onAgentComposerKeydown(
          new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
        );
      });
    };

    try {
      // Verify / slash droplist (5 items)
      input.value = "/";
      input.selectionStart = 1;
      act(() => {
        onAgentComposerInput();
      });
      const slashCount = popover.querySelectorAll(".ap-pop-item").length;
      expect(slashCount).toBe(5);
      expect(popover.scrollTop).toBe(0);
      assertActiveInViewport(0);

      for (let i = 1; i < slashCount; i++) {
        pressKey("ArrowDown");
        assertActiveInViewport(i);
      }
      expect(popover.scrollTop).toBeGreaterThan(0);

      // Wrap bottom -> top resets to 0
      pressKey("ArrowDown");
      expect(popover.scrollTop).toBe(0);
      assertActiveInViewport(0);

      // Wrap top -> bottom scrolls to show last item, then walk all the way up
      for (let i = slashCount - 1; i >= 0; i--) {
        pressKey("ArrowUp");
        assertActiveInViewport(i);
      }
      expect(popover.scrollTop).toBe(0);

      // Verify @ mention droplist (8 items)
      input.value = "@";
      input.selectionStart = 1;
      act(() => {
        onAgentComposerInput();
      });
      const mentionCount = popover.querySelectorAll(".ap-pop-item").length;
      expect(mentionCount).toBe(8);
      expect(popover.scrollTop).toBe(0);
      assertActiveInViewport(0);

      for (let i = 1; i < mentionCount; i++) {
        pressKey("ArrowDown");
        assertActiveInViewport(i);
      }
      expect(popover.scrollTop).toBeGreaterThan(0);

      pressKey("ArrowDown");
      expect(popover.scrollTop).toBe(0);
      assertActiveInViewport(0);

      for (let i = mentionCount - 1; i >= 0; i--) {
        pressKey("ArrowUp");
        assertActiveInViewport(i);
      }
      expect(popover.scrollTop).toBe(0);
    } finally {
      HTMLElement.prototype.getBoundingClientRect = origGetBoundingClientRect;
    }
  });

  it("falls back to scrollIntoView({ block: 'nearest' }) when popover layout metrics are zero", () => {
    render(<AgentComposerChromeIsland />);

    const input = document.getElementById("agent-composer-input") as HTMLTextAreaElement;
    const calls: Array<{ idx: string | undefined; arg: ScrollIntoViewOptions | boolean | undefined }> = [];
    const hadOwnScrollIntoView = Object.prototype.hasOwnProperty.call(
      HTMLElement.prototype,
      "scrollIntoView",
    );
    const origScrollIntoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function mockScrollIntoView(
      this: HTMLElement,
      arg?: ScrollIntoViewOptions | boolean,
    ) {
      calls.push({ idx: this.dataset?.popIdx, arg });
    };

    try {
      input.value = "/";
      input.selectionStart = 1;
      act(() => {
        onAgentComposerInput();
      });
      act(() => {
        onAgentComposerKeydown(
          new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
        );
      });
      expect(calls).toEqual([
        { idx: "0", arg: { block: "nearest" } },
        { idx: "1", arg: { block: "nearest" } },
      ]);
    } finally {
      if (hadOwnScrollIntoView) {
        HTMLElement.prototype.scrollIntoView = origScrollIntoView;
      } else {
        delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
      }
    }
  });

  it("keeps the draft and caret while browsing commands, ignores IME and prefixes only on confirmation", () => {
    render(<AgentComposerChromeIsland />);
    const input = document.getElementById("agent-composer-input") as HTMLTextAreaElement;
    input.value = "周末安排";
    input.setSelectionRange(1, 3);
    act(() => openSlashMenu());
    act(() => onAgentComposerKeydown(new KeyboardEvent("keydown", { key: "Enter", isComposing: true })));
    act(() => onAgentComposerKeydown(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(input.value).toBe("周末安排");
    expect([input.selectionStart, input.selectionEnd]).toEqual([1, 3]);
    act(() => openSlashMenu());
    act(() => onAgentComposerKeydown(new KeyboardEvent("keydown", { key: "Enter" })));
    expect(input.value).toBe("/onboard 周末安排");
  });

  it("prefills all built-in / slash commands with a trailing space without running a prompt", async () => {
    render(<AgentComposerChromeIsland />);
    const input = document.getElementById("agent-composer-input") as HTMLTextAreaElement;
    const popover = document.getElementById("agent-composer-popover")!;

    const origRunPrompt = piAgentRuntime.runPrompt.bind(piAgentRuntime);
    let runPromptCalls = 0;
    piAgentRuntime.runPrompt = async () => {
      runPromptCalls++;
      return {
        userText: "",
        assistantMarkdown: "",
        traces: [],
        toolDetails: [],
        providerUsed: "openai",
        modelUsed: "gpt-4.1",
        totalDurationMs: 1,
        sessionBranchKey: "proj-1::main",
        messageCount: 1,
      };
    };

    try {
      for (const expectedToken of ["/onboard", "/extract", "/whatif", "/distill", "/mode"]) {
        input.value = "/";
        input.selectionStart = 1;
        act(() => {
          onAgentComposerInput();
        });
        const items = Array.from(popover.querySelectorAll<HTMLButtonElement>(".ap-pop-item"));
        const btn = items.find(
          (el) => el.querySelector(".ap-pop-label")?.textContent === expectedToken,
        );
        expect(btn).toBeDefined();
        act(() => {
          fireEvent.mouseDown(btn!);
        });
        expect(input.value).toBe(`${expectedToken} `);
        expect(popover.classList.contains("open")).toBe(false);
      }
      expect(runPromptCalls).toBe(0);
    } finally {
      piAgentRuntime.runPrompt = origRunPrompt;
    }
  });

  it("renders active what-if branch context chip as non-removable with friendly title", () => {
    const base = makeSnapshot();
    const simSnap = {
      ...base,
      active_branch_id: "what-if/scenario-1",
      overview: {
        ...base.overview,
        branches: ["main", "what-if/scenario-1"],
        what_if_details: [
          {
            branch_id: "what-if/scenario-1",
            case_id: "case-1",
            pivot_node_id: "#f-1",
            title: "分阶段共管方案",
            hypothesis: "降低违约敞口",
            node_count: 1,
          },
        ],
      },
    } as unknown as RuntimeSnapshot;

    wb.SNAP = simSnap;
    hudStore.getState().setSnapshot(simSnap);

    render(<AgentComposerChromeIsland />);
    act(() => {
      renderAgentContextBar(true);
    });

    const ctxBar = document.getElementById("agent-context-bar")!;
    const branchChip = ctxBar.querySelector('[data-ctx-key="branch:what-if/scenario-1"]');
    expect(branchChip).not.toBeNull();
    expect(branchChip?.textContent).toContain("分阶段共管方案");
    expect(ctxBar.querySelector('[data-ctx-remove="branch:what-if/scenario-1"]')).toBeNull();
  });
});
