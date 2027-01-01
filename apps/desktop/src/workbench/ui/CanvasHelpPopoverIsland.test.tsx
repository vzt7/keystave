// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CANVAS_LEGEND_CLASS_ITEMS, CANVAS_LEGEND_STATUS_COLORS } from "../canvas/canvasLegendModel.ts";
import { NODE_CLASS_COLORS } from "../canvas/drawPrimitives.ts";
import { resolveEdgeRelationStyle } from "../canvas/edgeStyling.ts";
import { hudStore } from "../core/hudStore.ts";
import { wb } from "../core/state.ts";
import { CanvasHelpPopoverIsland } from "./CanvasHelpPopoverIsland.tsx";

describe("CanvasHelpPopoverIsland", () => {
  beforeEach(() => {
    cleanup();
    wb.currentLang = "zh";
    hudStore.getState().setLang("zh");
    document.body.innerHTML = `
      <div class="canvas-help-popover" id="canvas-help-popover" role="dialog" data-react-island="canvas-help-popover"></div>
    `;
  });

  afterEach(() => {
    cleanup();
  });

  it("renders tabbed legend and controls/shortcuts panels and switches cleanly", () => {
    render(<CanvasHelpPopoverIsland />);

    const pop = document.getElementById("canvas-help-popover")!;
    const legendTab = document.getElementById("canvas-help-tab-legend")!;
    const controlsTab = document.getElementById("canvas-help-tab-controls")!;
    const legendPanel = document.getElementById("canvas-help-panel-legend")!;
    const controlsPanel = document.getElementById("canvas-help-panel-controls")!;

    // Defaults to Legend tab with Controls & Shortcuts hidden
    expect(legendTab.getAttribute("aria-selected")).toBe("true");
    expect(controlsTab.getAttribute("aria-selected")).toBe("false");
    expect(legendPanel.hidden).toBe(false);
    expect(controlsPanel.hidden).toBe(true);
    expect(pop.querySelector('[data-slot="tab-slider"]')).not.toBeNull();

    expect(pop.querySelectorAll("[data-legend-class]").length).toBe(8);
    for (const item of CANVAS_LEGEND_CLASS_ITEMS) {
      const icon = pop.querySelector<HTMLElement>(`[data-legend-class="${item.cls}"]`);
      expect(icon?.querySelector("svg")).toBeTruthy();
      expect(icon?.getAttribute("aria-hidden")).toBe("true");
      expect(item.color.toUpperCase()).toBe(NODE_CLASS_COLORS[item.cls]);
    }

    expect(pop.querySelectorAll("[data-legend-status] svg")).toHaveLength(3);
    expect(pop.querySelector(".legend-dot")).toBeNull();
    expect(pop.querySelector('[data-legend-status="stale"]')).not.toBeNull();
    expect(pop.querySelector('[data-legend-status="falsified"]')).not.toBeNull();
    expect(pop.querySelector('[data-legend-status="what-if"]')).not.toBeNull();
    expect(CANVAS_LEGEND_STATUS_COLORS.stale).toBe("#F59E0B");
    expect(CANVAS_LEGEND_STATUS_COLORS.falsified).toBe("#F43F5E");

    for (const edgeKind of ["causes", "supports", "depends_on", "links", "falsifies", "supersedes"]) {
      expect(pop.querySelector(`[data-legend-edge="${edgeKind}"]`)).not.toBeNull();
    }
    const falsifiesPath = pop.querySelector('[data-legend-edge="falsifies"] path');
    expect(falsifiesPath?.getAttribute("stroke")).toBe("#F43F5E");
    const supersedesPath = pop.querySelector('[data-legend-edge="supersedes"] path');
    expect(supersedesPath?.getAttribute("stroke")).toBe(
      resolveEdgeRelationStyle("SUPERSEDES").fixedHex,
    );

    // Clicking the Controls & Shortcuts tab reveals controls & shortcuts and hides Legend
    fireEvent.click(controlsTab);
    expect(legendTab.getAttribute("aria-selected")).toBe("false");
    expect(controlsTab.getAttribute("aria-selected")).toBe("true");
    expect(legendPanel.hidden).toBe(true);
    expect(controlsPanel.hidden).toBe(false);

    expect(controlsPanel.textContent).toContain("Shift + 点击");
    expect(controlsPanel.textContent).toContain("框选节点，按住 Shift 追加");
    expect(controlsPanel.textContent).toContain("⌘ / Ctrl + 拖动");
    expect(controlsPanel.textContent).toContain("取消选择所有节点");
    expect(controlsPanel.textContent).toContain("Esc 或点击空白处");
    expect(controlsPanel.textContent).toContain("带入助理讨论");
    expect(pop.querySelector('[data-i18n="help.space3d"]')).not.toBeNull();
    expect(pop.querySelector('[data-i18n="help.rotate3d"]')).not.toBeNull();
    expect(pop.querySelector('[data-i18n="help.panZoom"]')).not.toBeNull();

    // Keyboard ArrowLeft switches back to Legend
    fireEvent.keyDown(document.getElementById("canvas-help-tabs")!, { key: "ArrowLeft" });
    expect(legendPanel.hidden).toBe(false);
    expect(controlsPanel.hidden).toBe(true);

    // Language switch updates copy reactively
    const zhTitle = pop.querySelector('[data-i18n="help.legendTitle"]')?.textContent ?? "";
    act(() => {
      wb.currentLang = "en";
      hudStore.getState().setLang("en");
    });
    const enTitle = pop.querySelector('[data-i18n="help.legendTitle"]')?.textContent ?? "";
    expect(controlsPanel.textContent).toContain("Shift + click");
    expect(controlsPanel.textContent).toContain("Box select, hold Shift to add");
    expect(controlsPanel.textContent).toContain("Discuss in Chat");
    expect(controlsPanel.textContent).toContain("Deselect all nodes");
    expect(enTitle).not.toBe(zhTitle);
    expect(enTitle.length).toBeGreaterThan(0);
  });
});
