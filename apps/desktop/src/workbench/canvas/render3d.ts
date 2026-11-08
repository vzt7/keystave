// 3D isometric sandbox scene renderer.
import { wb } from "../core/state.ts";
import { runScheduledCanvasPasses } from "./gl/glContext.ts";
import { markFramePhase, setFrameSceneCounts } from "./perf/frameProfiler.ts";
import {
  drawSandboxEdges3D,
  drawWhatIfPlinthRings3D,
  routeSandboxEdges3D,
} from "./sandbox3d/edges3d.ts";
import { renderSandboxGpuBase3D } from "./sandbox3d/gpuScene3d.ts";
import {
  drawOverNodeOverlays3D,
  drawSandboxNodes3D,
  drawUnderNodeOverlays3D,
} from "./sandbox3d/nodes3d.ts";
import { placeSandboxNodes3D, prepareSandboxScene3D } from "./sandbox3d/scene3d.ts";
import {
  drawSandboxTerritoryCaptions3D,
  layoutSandboxTerritories3D,
} from "./sandbox3d/territories3d.ts";
import type { FrameTheme } from "./theme/frameTheme.ts";

// ============================================================================
// MODE B: 3D ISOMETRIC LOW-POLY SIMULATION SANDBOX DIORAMA
// (一体倾斜底层范围层 + 聚焦高亮/默认淡化 + 自由拖拽自动保存 + 仅选中按链路高亮)
// ============================================================================

export function render3DIsometricSandboxScene(
  ctx: CanvasRenderingContext2D,
  frame: FrameTheme,
  animTick: number,
  viewportW = 1280,
  viewportH = 800,
  activelyDraggedNodeId: string | null = null,
  activelyDraggedTerritoryId: string | null = null,
) {
  if (!wb.SNAP) return;
  const snap = wb.SNAP;
  const scene = prepareSandboxScene3D(snap);
  markFramePhase("prepare");
  placeSandboxNodes3D(frame, activelyDraggedNodeId, activelyDraggedTerritoryId, scene);
  markFramePhase("place");
  const territoryLayout = layoutSandboxTerritories3D(
    ctx,
    viewportW,
    viewportH,
    activelyDraggedNodeId,
    activelyDraggedTerritoryId,
    scene,
  );
  markFramePhase("layout");
  let gpuPass!: ReturnType<typeof renderSandboxGpuBase3D>;
  let edgeRoutes!: ReturnType<typeof routeSandboxEdges3D>;
  let captionPass!: ReturnType<typeof drawUnderNodeOverlays3D>;
  let nodePass!: ReturnType<typeof drawSandboxNodes3D>;
  runScheduledCanvasPasses("3d", {
    slabs: () => {
      gpuPass = renderSandboxGpuBase3D(
        ctx,
        frame,
        animTick,
        viewportW,
        viewportH,
        scene,
        territoryLayout,
        activelyDraggedNodeId,
      );
      markFramePhase("gpuBase");
    },
    territory_captions: () => {
      drawSandboxTerritoryCaptions3D(
        ctx,
        frame,
        animTick,
        activelyDraggedTerritoryId,
        scene,
        territoryLayout,
        gpuPass,
      );
    },
    what_if_rings: () => {
      drawWhatIfPlinthRings3D(ctx, scene, gpuPass);
      markFramePhase("captions");
    },
    edges: () => {
      edgeRoutes = routeSandboxEdges3D(snap, scene, gpuPass);
      markFramePhase("route");
      drawSandboxEdges3D(snap, ctx, frame, animTick, scene, edgeRoutes);
      markFramePhase("edges");
    },
    under_node_overlays: () => {
      captionPass = drawUnderNodeOverlays3D(
        snap,
        ctx,
        animTick,
        scene,
        gpuPass,
        viewportW,
        viewportH,
      );
      markFramePhase("captions");
    },
    sculptures: () => {
      nodePass = drawSandboxNodes3D(
        snap,
        ctx,
        frame,
        animTick,
        viewportW,
        viewportH,
        scene,
        gpuPass,
        captionPass,
      );
      markFramePhase("nodes");
    },
    overlay: () => {
      drawOverNodeOverlays3D(snap, ctx, animTick, scene, captionPass);
      markFramePhase("overlay");
    },
  });
  setFrameSceneCounts(
    nodePass.visibleNodeCount,
    edgeRoutes.preparedEdges3d.length,
    scene.filteredScene3d.renderableNodes.length,
    scene.filteredScene3d.renderableEdges.length,
  );
}
