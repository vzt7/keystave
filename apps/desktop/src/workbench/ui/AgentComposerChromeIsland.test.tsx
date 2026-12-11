// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeAgentPopover, onAgentComposerInput } from "../agent/agentComposer.ts";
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
    expect(hint.textContent).toContain("case-1.md");
  });
});
