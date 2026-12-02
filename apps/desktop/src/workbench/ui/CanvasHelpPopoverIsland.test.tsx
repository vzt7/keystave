// @vitest-environment happy-dom
import { act, cleanup, render } from "@testing-library/react";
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

  it("renders all 8 semantic classes, 3 statuses, 6 edge relations, controls, and shortcuts cleanly", () => {
    render(<CanvasHelpPopoverIsland />);

    const pop = document.getElementById("canvas-help-popover")!;
    expect(pop.querySelectorAll("[data-legend-class]").length).toBe(8);
    for (const item of CANVAS_LEGEND_CLASS_ITEMS) {
      const dot = pop.querySelector<HTMLElement>(`[data-legend-class="${item.cls}"]`);
      expect(dot).not.toBeNull();
      expect(item.color.toUpperCase()).toBe(NODE_CLASS_COLORS[item.cls]);
    }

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

    expect(pop.querySelector('[data-i18n="help.space3d"]')).not.toBeNull();
    expect(pop.querySelector('[data-i18n="help.rotate3d"]')).not.toBeNull();
    expect(pop.querySelector('[data-i18n="help.panZoom"]')).not.toBeNull();

    // Language switch updates copy reactively
    const zhTitle = pop.querySelector('[data-i18n="help.legendTitle"]')?.textContent ?? "";
    act(() => {
      wb.currentLang = "en";
      hudStore.getState().setLang("en");
    });
    const enTitle = pop.querySelector('[data-i18n="help.legendTitle"]')?.textContent ?? "";
    expect(enTitle).not.toBe(zhTitle);
    expect(enTitle.length).toBeGreaterThan(0);
  });
});
