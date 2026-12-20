// 2D workflow scene renderer.
import { wb } from "../core/state.ts";
import { sharedCanvasHdrBloomPass } from "./gl/bloomPass.ts";
import { getActiveCanvasGlRuntime, runScheduledCanvasPasses } from "./gl/glContext.ts";
import { markFramePhase, setFrameSceneCounts } from "./perf/frameProfiler.ts";
import type { FrameTheme } from "./theme/frameTheme.ts";
import {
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
  const snap = wb.SNAP;
  const scene = prepareWorkflowScene2D(snap);
  markFramePhase("prepare");
  placeWorkflowNodes2D(frame, activelyDraggedNodeId, activelyDraggedTerritoryId, scene);
  markFramePhase("place");
  let territoryPass!: ReturnType<typeof drawWorkflowTerritories2D>;
  let edgeRoutes!: ReturnType<typeof routeWorkflowEdges2D>;
  let nodePass!: ReturnType<typeof drawWorkflowNodeCards2D>;
  runScheduledCanvasPasses("2d", {
    territories2d: () => {
      territoryPass = drawWorkflowTerritories2D(
        ctx,
        frame,
        activelyDraggedNodeId,
        viewportW,
        viewportH,
        activelyDraggedTerritoryId,
        scene,
      );
      markFramePhase("layout");
    },
    edges: () => {
      edgeRoutes = routeWorkflowEdges2D(snap, scene, viewportW, viewportH);
      markFramePhase("route");
      drawWorkflowEdges2D(snap, ctx, frame, animTick, edgeRoutes);
      markFramePhase("edges");
    },
    cards2d: () => {
      // Resolve 2D HDR optical bloom on glowing causal edge pulses before drawing crisp obsidian cards
      sharedCanvasHdrBloomPass.resolveHdrScene(getActiveCanvasGlRuntime()?.getGlContext() ?? null, {
        bloomIntensity: 0.26,
      });
      nodePass = drawWorkflowNodeCards2D(
        snap,
        ctx,
        frame,
        viewportW,
        viewportH,
        scene,
        territoryPass,
        activelyDraggedNodeId,
      );
      markFramePhase("nodes");
    },
  });
  setFrameSceneCounts(
    nodePass.visibleNodeCount,
    edgeRoutes.preparedEdges2d.length,
    scene.filteredScene2d.renderableNodes.length,
    scene.filteredScene2d.renderableEdges.length,
    scene.sceneStatic.edgeBundles.length,
    scene.sceneStatic.edgeBundles.reduce((sum, bundle) => sum + bundle.members.length, 0),
  );
}
