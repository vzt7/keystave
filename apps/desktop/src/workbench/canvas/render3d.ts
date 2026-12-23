// 3D isometric sandbox scene renderer.
import { wb } from "../core/state.ts";
import { sharedCanvasHdrBloomPass } from "./gl/bloomPass.ts";
import { getActiveCanvasGlRuntime, runScheduledCanvasPasses } from "./gl/glContext.ts";
import { markFramePhase, setFrameSceneCounts } from "./perf/frameProfiler.ts";
import {
  drawSandboxEdges3D,
  drawWhatIfPlinthRings3D,
} from "./sandbox3d/edges3d.ts";
import { routeSandboxEdges3D } from "./sandbox3d/edgeRouting3d.ts";
import { renderSandboxGpuBase3D } from "./sandbox3d/gpuScene3d.ts";
import {
  drawSandboxNodes3D,
  orderSandboxCaptions3D,
} from "./sandbox3d/nodes3d.ts";
import { placeSandboxNodes3D, prepareSandboxScene3D } from "./sandbox3d/scene3d.ts";
import {
  drawSandboxTerritoryCaptions3D,
  drawVolumetricTerritoryCaptions3D,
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
  let captionPass!: ReturnType<typeof orderSandboxCaptions3D>;
  let nodePass!: ReturnType<typeof drawSandboxNodes3D>;
  const gl = getActiveCanvasGlRuntime()?.getGlContext() ?? null;
  const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
  const hdrPixelW = ctx.canvas.width || Math.round(viewportW * dpr);
  const hdrPixelH = ctx.canvas.height || Math.round(viewportH * dpr);
  sharedCanvasHdrBloomPass.beginHdrScene(gl, hdrPixelW, hdrPixelH);
  try {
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
      caption_order: () => {
        captionPass = orderSandboxCaptions3D(scene, gpuPass);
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
      node_captions: () => {
        drawVolumetricTerritoryCaptions3D(
          ctx,
          frame,
          activelyDraggedTerritoryId,
          scene,
          territoryLayout,
          gpuPass,
        );
      },
    });
  } finally {
    sharedCanvasHdrBloomPass.abortIfActive(gl);
  }
  setFrameSceneCounts(
    nodePass.visibleNodeCount,
    edgeRoutes.preparedEdges3d.length,
    scene.filteredScene3d.renderableNodes.length,
    scene.filteredScene3d.renderableEdges.length,
    scene.sceneStatic.edgeBundles.length,
    scene.sceneStatic.edgeBundles.reduce((sum, bundle) => sum + bundle.members.length, 0),
  );
}
