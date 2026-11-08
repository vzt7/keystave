// 2D workflow scene renderer.
import { wb } from "../core/state.ts";
import { markFramePhase, setFrameSceneCounts } from "./perf/frameProfiler.ts";
import type { FrameTheme } from "./theme/frameTheme.ts";
import {
  drawOverNodeOverlays2D,
  drawUnderNodeOverlays2D,
  drawWorkflowEdges2D,
  routeWorkflowEdges2D,
} from "./workflow2d/edges2d.ts";
import { drawWorkflowNodeCards2D } from "./workflow2d/nodeCards2d.ts";
import { placeWorkflowNodes2D, prepareWorkflowScene2D } from "./workflow2d/scene2d.ts";
import { drawWorkflowTerritories2D } from "./workflow2d/territories2d.ts";

// ============================================================================
// MODE A: 2D WORKFLOW GRAPH UI/UX
// (Multi-Layout + Free Dragging + Faded/Focus-Reactive Doc Territories + Selection-Only Chain Highlight)
// ============================================================================

export function render2DWorkflowScene(
  ctx: CanvasRenderingContext2D,
  frame: FrameTheme,
  animTick: number,
  activelyDraggedNodeId: string | null = null,
  viewportW = 1280,
  viewportH = 800,
  activelyDraggedTerritoryId: string | null = null,
) {
  if (!wb.SNAP) return;
  const scene = prepareWorkflowScene2D(wb.SNAP);
  markFramePhase("prepare");
  placeWorkflowNodes2D(frame, activelyDraggedNodeId, activelyDraggedTerritoryId, scene);
  markFramePhase("place");
  const territoryPass = drawWorkflowTerritories2D(
    ctx,
    frame,
    activelyDraggedNodeId,
    viewportW,
    viewportH,
    activelyDraggedTerritoryId,
    scene,
  );
  markFramePhase("layout");
  const overlayPass = drawUnderNodeOverlays2D(wb.SNAP, ctx, animTick, scene);
  markFramePhase("overlay");
  const edgeRoutes = routeWorkflowEdges2D(wb.SNAP, scene, viewportW, viewportH);
  markFramePhase("route");
  drawWorkflowEdges2D(wb.SNAP, ctx, frame, animTick, edgeRoutes);
  markFramePhase("edges");
  const nodePass = drawWorkflowNodeCards2D(
    wb.SNAP,
    ctx,
    frame,
    viewportW,
    viewportH,
    scene,
    territoryPass,
    activelyDraggedNodeId,
  );
  markFramePhase("nodes");
  drawOverNodeOverlays2D(wb.SNAP, ctx, animTick, overlayPass);
  markFramePhase("overlay");
  setFrameSceneCounts(
    nodePass.visibleNodeCount,
    edgeRoutes.preparedEdges2d.length,
    scene.filteredScene2d.renderableNodes.length,
    scene.filteredScene2d.renderableEdges.length,
  );
}
