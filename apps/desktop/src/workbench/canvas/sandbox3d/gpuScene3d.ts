// 3D SDF sculpture inputs and the GPU backdrop / territory slab passes.
import { selectNodeMeshArchetype } from "../../../meshes3d.ts";
import {
  type SdfNodeSculptureInput,
  type SdfTerritorySlabInput,
  sharedSdfStudioRenderer,
} from "../../../sdfStudioRenderer.ts";
import { isNativeTauriWindow } from "../../core/ipc.ts";
import { wb } from "../../core/state.ts";
import type {
  WorldPluginChipHitBox,
  WorldSwimlaneHeaderHitBox,
  WorldWhatIfChipHitBox,
} from "../canvasTypes.ts";
import { computeNodeAnimPhase } from "../drawPrimitives.ts";
import type { SandboxScene3D } from "./scene3d.ts";
import type { SandboxTerritoryLayout3D } from "./territories3d.ts";

/** Builds the SDF slab and sculpture inputs, then renders the backdrop and territory slab passes. */
export function renderSandboxGpuBase3D(
  ctx: CanvasRenderingContext2D,
  theme: string,
  animTick: number,
  viewportW: number,
  viewportH: number,
  scene: SandboxScene3D,
  territoryLayout: SandboxTerritoryLayout3D,
) {
  const { isNodeSelected, rig, sandboxNodes } = scene;
  const { preparedTerritories } = territoryLayout;
  // Prepare sorted 3D node models and GPU SDF input descriptors
  const sortedModels = Array.from(sandboxNodes.entries())
    .filter(
      ([key, item]) =>
        !(
          item.node.branch_id === "main" &&
          key === item.node.node_id.replace(/^#/, "") &&
          sandboxNodes.has(`${key}::main`)
        ),
    )
    .sort((a, b) => b[1].depth - a[1].depth);

  const hexToRgb01 = (hex: string): [number, number, number] => {
    const c = hex.replace("#", "").trim();
    if (c.length !== 6) return [0.06, 0.73, 0.51];
    return [
      parseInt(c.slice(0, 2), 16) / 255,
      parseInt(c.slice(2, 4), 16) / 255,
      parseInt(c.slice(4, 6), 16) / 255,
    ];
  };

  const sdfSlabs: SdfTerritorySlabInput[] = preparedTerritories.map((t) => ({
    minX: t.smoothBnd.minX,
    minY: t.smoothBnd.minY,
    maxX: Math.max(t.smoothBnd.minX + 220, t.smoothBnd.maxX),
    maxY: Math.max(t.smoothBnd.minY + 160, t.smoothBnd.maxY),
    isPrinciple: t.bnd.info.kind === "principle",
    focusAlpha: t.focusAlpha,
    isDimmed: t.isDimmed,
  }));

  const sdfNodes: SdfNodeSculptureInput[] = sortedModels.map(([, item]) => {
    const cleanId = item.node.node_id.replace(/^#/, "");
    const isOtherDoc = item.isDimmedOtherDoc;
    const branchAlpha = item.branchFocus.alphaMultiplier;
    const archetype = selectNodeMeshArchetype(
      item.node.node_type,
      item.effectiveStatus,
      item.node.layer,
    );
    const archetypeCode =
      archetype === "note_prism_gem"
        ? 1
        : archetype === "decision_citadel"
          ? 2
          : archetype === "principle_sanctuary"
            ? 3
            : archetype === "falsified_relic"
              ? 4
              : 0;
    const accentHex = isOtherDoc ? "#52525B" : item.smoothAccent;
    return {
      wx: item.wx,
      wy: item.wy,
      wz: item.wz,
      archetypeCode,
      statusRgb: hexToRgb01(accentHex),
      isFocused: !isOtherDoc && isNodeSelected(cleanId),
      isHovered: !isOtherDoc && wb.hoveredNodeId === cleanId,
      isStale: item.effectiveStatus === "stale",
      inSpotlight: !isOtherDoc ? item.inSpotlight && branchAlpha >= 0.55 : false,
      emphasisMix: !isOtherDoc
        ? Math.max(item.emphMix, item.nodeWeight * 0.36) * item.temporalPresence * branchAlpha
        : 0.0,
      spotlightMix: !isOtherDoc ? item.spotMix * item.temporalPresence * branchAlpha : 0.0,
      opacity: item.visualOpacity,
      sculptureScale: item.scale3d,
      isDimmed: isOtherDoc,
      animPhase: computeNodeAnimPhase(cleanId),
    };
  });

  const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
  const sdfScene = {
    pixelWidth: ctx.canvas.width || Math.round(viewportW * dpr),
    pixelHeight: ctx.canvas.height || Math.round(viewportH * dpr),
    dpr,
    panX: wb.panX,
    panY: wb.panY,
    zoom: wb.zoom,
    theme,
    prevTheme: wb.themeTransitionFrom,
    themeMix: wb.themeTransitionMix,
    rig,
    animTick,
    slabs: sdfSlabs,
    nodes: sdfNodes,
  };

  // ── Layer 0: Unified 3D World-Space Stage Plane (Z = -22) physically coupled to all Territory Islands & Nodes ──
  if (!isNativeTauriWindow()) {
    sharedSdfStudioRenderer.renderBackdropPass(ctx, sdfScene);
  }

  // ── Layer 1: GPU Per-Pixel SDF Raymarched Multi-Tiered Territory Islands + 3D Corner Props ──
  const nextWhatIfChipHitBoxes: WorldWhatIfChipHitBox[] = [];
  const nextPluginChipHitBoxes: WorldPluginChipHitBox[] = [];
  const nextSwimlaneHeaderHitBoxes: WorldSwimlaneHeaderHitBox[] = [];
  const gpuSlabsRendered = sharedSdfStudioRenderer.renderSlabsPass(ctx, sdfScene);
  return {
    gpuSlabsRendered,
    nextPluginChipHitBoxes,
    nextSwimlaneHeaderHitBoxes,
    nextWhatIfChipHitBoxes,
    sdfScene,
    sortedModels,
  };
}

export type SandboxGpuPass3D = ReturnType<typeof renderSandboxGpuBase3D>;
