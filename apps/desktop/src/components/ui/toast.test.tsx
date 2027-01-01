import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { HUD_PORTAL_ID } from "#lib/portal";
import { buildToastAddOptions, resolveToastTone } from "#lib/toast";
import { showToast } from "../../workbench/core/dom.ts";
import { wb } from "../../workbench/core/state.ts";
import { syncBottomDockDomAttributes } from "../../workbench/dock/bottomDock.ts";
import { syncStageToggleButtons } from "../../workbench/drawer/rightDrawer.ts";
import { initPureDocumentDrawerInteractions } from "../../workbench/editor/documentDrawer.ts";
import { wireOutsideClickDismissal } from "../../workbench/globalInput.ts";
import { Toaster, toast } from "./toast.tsx";

let portal: HTMLElement;

beforeEach(() => {
  portal = document.createElement("div");
  portal.id = HUD_PORTAL_ID;
  document.body.append(portal);
});

afterEach(() => {
  act(() => {
    toast.close();
  });
  cleanup();
  document.body.replaceChildren();
});

test("resolveToastTone and buildToastAddOptions derive semantic tones and timeouts from HUD badges", () => {
  expect(resolveToastTone("KEYSTAVE")).toBe("default");
  expect(resolveToastTone("MCP ERROR")).toBe("error");
  expect(resolveToastTone("MCP · ERROR")).toBe("error");
  expect(resolveToastTone("ERROR")).toBe("error");
  expect(resolveToastTone("MCP OK")).toBe("success");
  expect(resolveToastTone("MCP · OK")).toBe("success");
  expect(resolveToastTone("PROMOTED")).toBe("success");
  expect(resolveToastTone("SYNC")).toBe("success");
  expect(resolveToastTone("AGENT", "warning")).toBe("warning");

  const errOpts = buildToastAddOptions("Connection refused", "MCP ERROR");
  expect(errOpts.type).toBe("error");
  expect(errOpts.priority).toBe("high");
  expect(errOpts.timeout).toBe(4200);
  expect(errOpts.data?.badge).toBe("MCP ERROR");

  const okOpts = buildToastAddOptions("Saved file", "SYNC", { id: "doc-sync" });
  expect(okOpts.id).toBe("doc-sync");
  expect(okOpts.type).toBe("success");
  expect(okOpts.timeout).toBe(2600);
});

test("Toaster portals into #ks-react-portal at bottom-right, renders a text-only status badge, upserts by id, and closes with icons.ts glyph", async () => {
  render(<Toaster />);

  const viewport = portal.querySelector<HTMLElement>('[data-slot="toast-viewport"]');
  expect(viewport).not.toBeNull();
  expect(viewport?.className).toContain("right-4");
  expect(viewport?.className).toContain("bottom-[46px]");

  act(() => {
    showToast("Built-in MCP check failed: timeout", "MCP ERROR", {
      id: "mcp-status",
      description: "Verify config.toml token",
    });
  });

  expect(portal.querySelector('[data-slot="toast-title"]')?.textContent).toBe(
    "Built-in MCP check failed: timeout",
  );
  expect(portal.querySelector('[data-slot="toast-description"]')?.textContent).toBe(
    "Verify config.toml token",
  );
  expect(portal.querySelector('[role="alert"]')?.textContent).toContain(
    "Built-in MCP check failed: timeout",
  );

  const badge = portal.querySelector<HTMLElement>('[data-slot="toast-badge"]');
  expect(badge?.textContent).toBe("MCP ERROR");
  expect(badge?.getAttribute("data-tone")).toBe("error");
  expect(badge?.querySelector('[data-slot="toast-dot"]')).toBeNull();
  expect(portal.querySelector('[data-slot="toast-close"] [data-slot="icon"] svg')).not.toBeNull();

  // Upserting with the same `id` updates the toast in place instead of stacking a duplicate.
  act(() => {
    showToast("Built-in MCP answered with 12 tools", "MCP OK", { id: "mcp-status" });
  });
  expect(portal.querySelectorAll('[data-slot="toast"]')).toHaveLength(1);
  expect(portal.querySelector('[data-slot="toast-title"]')?.textContent).toBe(
    "Built-in MCP answered with 12 tools",
  );
  expect(portal.querySelector('[data-slot="toast-badge"]')?.getAttribute("data-tone")).toBe("success");

  const closeBtn = portal.querySelector<HTMLElement>('[data-slot="toast-close"]');
  expect(closeBtn).not.toBeNull();
  await act(async () => {
    fireEvent.click(closeBtn as HTMLElement);
  });
  expect(
    portal.querySelector('[data-slot="toast"]')?.getAttribute("data-ending-style") !== null ||
      portal.querySelectorAll('[data-slot="toast"]').length === 0,
  ).toBe(true);
});

test("toasts queued before Toaster mounts replay immediately upon mount", () => {
  showToast("Theme warning queued at boot", "THEME");
  render(<Toaster />);
  expect(portal.querySelector('[data-slot="toast-title"]')?.textContent).toBe(
    "Theme warning queued at boot",
  );
});

test("toast placement follows stage and dock changes even when the dock stays open across tabs", () => {
  const { activeStageMode, bottomDockOpenState } = wb;
  try {
    wb.activeStageMode = "canvas";
    wb.bottomDockOpenState = { hoverOpen: false, pinnedByClick: false, isOpen: false };
    syncStageToggleButtons();
    syncBottomDockDomAttributes();
    expect(portal.hasAttribute("data-canvas-stage")).toBe(true);
    expect(portal.hasAttribute("data-bottom-dock-open")).toBe(false);

    wb.bottomDockOpenState.isOpen = true;
    syncBottomDockDomAttributes();
    wb.activeStageMode = "preview";
    syncStageToggleButtons();
    expect(portal.hasAttribute("data-canvas-stage")).toBe(false);
    wb.activeStageMode = "canvas";
    syncStageToggleButtons();
    expect(portal.matches("[data-canvas-stage][data-bottom-dock-open]")).toBe(true);

    wb.bottomDockOpenState.isOpen = false;
    syncBottomDockDomAttributes();
    expect(portal.hasAttribute("data-bottom-dock-open")).toBe(false);
  } finally {
    Object.assign(wb, { activeStageMode, bottomDockOpenState });
  }
});

test("clicking a toast inside #ks-react-portal does not dismiss a temporary right drawer or open bottom dock", async () => {
  const stage = document.createElement("div");
  stage.id = "unified-main-stage";
  const pane = document.createElement("aside");
  pane.id = "ks-editor-pane";
  const dock = document.createElement("footer");
  dock.id = "aeon-scrubber-dock";
  document.body.append(stage, pane, dock);

  wb.activeStageMode = "canvas";
  wb.canvasDrawerState = "expanded";
  wb.rightDrawerState = {
    ...wb.rightDrawerState,
    stageMode: "canvas",
    drawerState: "expanded",
    expandMode: "temporary",
    lastExpandMode: "temporary",
    hoverOpen: false,
    hoverClickedInside: false,
    isOpen: true,
  };
  wb.bottomDockOpenState = {
    hoverOpen: false,
    pinnedByClick: true,
    isOpen: true,
  };

  initPureDocumentDrawerInteractions();
  wireOutsideClickDismissal();

  render(<Toaster />);
  let actionClicked = false;
  act(() => {
    showToast("Reverted change", "UNDO", {
      action: {
        label: "Inspect",
        onClick: () => {
          actionClicked = true;
        },
      },
    });
  });

  const actionBtn = await screen.findByRole("button", { name: "Inspect" });
  fireEvent.mouseDown(actionBtn);
  fireEvent.click(actionBtn);

  expect(actionClicked).toBe(true);
  expect(wb.canvasDrawerState).toBe("expanded");
  expect(wb.bottomDockOpenState.isOpen).toBe(true);
});

test("ToastViewport renders above modal dialogs (z-[80] > Dialog z-50)", () => {
  render(<Toaster />);
  const viewport = portal.querySelector<HTMLElement>('[data-slot="toast-viewport"]');
  expect(viewport).not.toBeNull();
  expect(viewport?.className).toContain("z-[80]");
});
