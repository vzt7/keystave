// Canvas pointer/wheel interaction and the requestAnimationFrame render loop.
import {
  applyWheelZoomImpulse,
  KeystaveCameraRig3D,
  stepCriticallyDampedZoomSpring,
  type ZoomDampingSpringState,
} from "../../cameraRig3d.ts";
import {
  applySwimlaneDragDelta,
  filterAndOverlayCounterfactualScene,
  shouldShowNodeInBranchView,
  type SwimlaneDragSnapshot,
} from "../../diffAndWhatIf.ts";
import { renderAgentContextBar } from "../agent/agentRender.ts";
import { cleanNodeIdOf, showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { callIpc, getTauriInvoke } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import type { NodeSpatialLayout } from "../core/types.ts";
import { applyBottomDockOpenState, setActiveBottomDockTab } from "../dock/bottomDock.ts";
import { renderWhatIfBottomDock } from "../dock/whatIfDock.ts";
import { openCreateWhatIfModal, openWhatIfStepModal } from "../dock/whatIfModals.ts";
import { getResolvedWhatIfDetails } from "../dock/whatIfModel.ts";
import { expandRightDrawer } from "../drawer/rightDrawer.ts";
import { openSourceCitation, renderSourceAndProvenanceBar } from "../editor/sourceCitations.ts";
import {
  computeProjectSpatialLayout,
  computeProjectTerritories,
  computeTargetNodeOffsetInTerritory,
} from "../layout/projectLayout.ts";
import { updateFloatingNodeInspector } from "../toolbar/toolbarUi.ts";
import { focusWhatIfScenarioOnCanvas } from "./cameraFocus.ts";
import { selectNodeOnCanvas } from "./canvasNavigation.ts";
import type {
  WorldPluginChipHitBox,
  WorldSourceChipHitBox,
  WorldSwimlaneHeaderHitBox,
  WorldTerritoryHitBox,
  WorldWhatIfChipHitBox,
} from "./canvasTypes.ts";
import {
  applyTerritoryDragDelta,
  getCustomNodePosKey,
  getCustomTerritoryOffsetKey,
  hitTestSwimlaneHeaderBox,
  hitTestTerritoryHeaderBox,
  saveCustomNodePositionsToStorage,
  type TerritoryDragSnapshot,
} from "./customPositions.ts";
import { drawScreenBackdrop, stepThemeTransition } from "./drawPrimitives.ts";
import { resolveCanvasCursorStyle } from "./nodeRenderModel.ts";
import { render2DWorkflowScene } from "./render2d.ts";
import { render3DIsometricSandboxScene } from "./render3d.ts";
import { getVisibleCanvasCenterX } from "./sceneBounds.ts";
import {
  applyCanvasNodeSelection,
  getCurrentCanvasSelectionState,
  setSingleCanvasNodeSelection,
  syncCanvasSelectionState,
} from "./selection.ts";
import { computeZoomThroughLayerTransform, stepViewDimensionTransition } from "./viewDimension.ts";
import { saveCanvasViewportStateToStorage } from "./viewport.ts";

let offscreenTransitionCanvas: HTMLCanvasElement | null = null;
let offscreenTransitionCtx: CanvasRenderingContext2D | null = null;

/**
 * Dual-Mode Spatial Renderer with Unified World-Space Affine Transform (Zero Zoom Text Jitter!):
 * - Mode 3D (`activeViewMode === "3d"`): 2.5D Isometric Low-Poly Simulation Sandbox Diorama
 *   with unified tilted ground-layer territories, free node dragging, and camera-reactive soft splines.
 * - Mode 2D (`activeViewMode === "2d"`): Authoritative Node-Port Workflow Graph UI/UX.
 */
export function startDioramaAndBoardLoop() {
  const canvas = document.getElementById("bitemporal-graph-canvas") as HTMLCanvasElement | null;
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  let isDragging = false;
  let isOrbitDragging = false;
  let dragMoved = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let orbitDownClientX = 0;
  let orbitDownClientY = 0;

  // Item 4: Free Node & Territory Dragging State (works in both 2D and 2.5D/3D modes & auto-saves to localStorage)
  let draggingNode: {
    nodeId: string;
    branchId: string;
    caseId: string;
    lineNumber: number;
    startClientX: number;
    startClientY: number;
    startNodeWx: number;
    startNodeWy: number;
    moved: boolean;
  } | null = null;

  let draggingTerritory: {
    caseId: string;
    relPath: string;
    title: string;
    startClientX: number;
    startClientY: number;
    snapshot: TerritoryDragSnapshot;
    moved: boolean;
  } | null = null;

  let draggingSwimlane: {
    key: string;
    caseId: string;
    branchId: string;
    pivotNodeId: string;
    startClientX: number;
    startClientY: number;
    snapshot: SwimlaneDragSnapshot;
    moved: boolean;
  } | null = null;

  const collectSwimlaneDragSnapshot = (
    caseId: string,
    branchId: string,
    mode: "2d" | "3d",
  ): SwimlaneDragSnapshot => {
    const nodes: Array<{
      cleanId: string;
      customKey: string;
      startWx: number;
      startWy: number;
    }> = [];
    if (wb.SNAP && wb.SNAP.scene) {
      const spatialLayout = computeProjectSpatialLayout({ mode });
      const territories = spatialLayout.territories;
      const territoryTotals = new Map<string, number>();
      const territoryCounter = new Map<string, number>();
      const filteredDrag = filterAndOverlayCounterfactualScene(
        wb.SNAP.scene.nodes,
        wb.SNAP.scene.edges,
        wb.SNAP.active_branch_id,
        wb.showAllWhatIfBranches,
      );
      const mapped: Array<{
        n: NodeSpatialLayout;
        territoryKey: string;
        isBranchVisible: boolean;
      }> = [];
      for (const n of filteredDrag.renderableNodes) {
        let territoryKey = n.case_id;
        if (!territories.has(territoryKey)) {
          const matched = Array.from(territories.values()).find(
            (tItem) =>
              tItem.case_id === n.case_id ||
              (tItem.kind === "principle" && (n.layer === 5 || n.node_type === "principle")),
          );
          if (matched) {
            territoryKey = matched.case_id;
          }
        }
        if (!territories.has(territoryKey)) continue;
        const isBranchVisible = shouldShowNodeInBranchView(
          n.branch_id,
          wb.SNAP.active_branch_id,
          wb.showAllWhatIfBranches,
        );
        mapped.push({ n, territoryKey, isBranchVisible });
        if (isBranchVisible) {
          territoryTotals.set(territoryKey, (territoryTotals.get(territoryKey) ?? 0) + 1);
        }
      }

      mapped.forEach(({ n, territoryKey, isBranchVisible }, globalIdx) => {
        const localIdx = territoryCounter.get(territoryKey) ?? 0;
        if (isBranchVisible) {
          territoryCounter.set(territoryKey, localIdx + 1);
        }
        if (territoryKey !== caseId || n.branch_id !== branchId) return;
        const tinfo = territories.get(territoryKey);
        if (!tinfo) return;
        const cleanId = n.node_id.replace(/^#/, "");
        const customKey = getCustomNodePosKey(cleanId, n.branch_id, mode);
        const existingCustom = wb.customNodePosMap.get(customKey);
        if (existingCustom) {
          nodes.push({
            cleanId,
            customKey,
            startWx: existingCustom.wx,
            startWy: existingCustom.wy,
          });
          return;
        }
        const hitBox = wb.renderedNodeHitBoxes.find(
          (b) => b.node_id === cleanId && b.branch_id === n.branch_id,
        );
        if (hitBox) {
          nodes.push({
            cleanId,
            customKey,
            startWx: Math.round(hitBox.nodeWx),
            startWy: Math.round(hitBox.nodeWy),
          });
          return;
        }
        const totalInTerritory = territoryTotals.get(territoryKey) ?? 1;
        const offset = computeTargetNodeOffsetInTerritory(
          n,
          localIdx,
          totalInTerritory,
          globalIdx,
          mode,
          spatialLayout.nodeOffsets,
        );
        nodes.push({
          cleanId,
          customKey,
          startWx: Math.round(tinfo.originX + offset.dx),
          startWy: Math.round(tinfo.originY + offset.dy),
        });
      });
    }
    return {
      caseId,
      branchId,
      mode,
      nodes,
    };
  };

  const hitTestSwimlaneHeader = (
    worldX: number,
    worldY: number,
  ): WorldSwimlaneHeaderHitBox | null => {
    for (let i = wb.renderedSwimlaneHeaderHitBoxes.length - 1; i >= 0; i--) {
      const sh = wb.renderedSwimlaneHeaderHitBoxes[i];
      if (hitTestSwimlaneHeaderBox(sh, worldX, worldY, wb.activeViewMode)) {
        return sh;
      }
    }
    return null;
  };

  const collectTerritoryCustomNodeSnapshot = (
    caseId: string,
    mode: "2d" | "3d",
  ): TerritoryDragSnapshot => {
    const territoryKey = getCustomTerritoryOffsetKey(caseId, mode);
    const curTerr = wb.customTerritoryOffsetMap.get(territoryKey) ?? { dx: 0, dy: 0 };
    const startCustomNodes: Array<{ customKey: string; startWx: number; startWy: number }> = [];
    if (wb.SNAP && wb.SNAP.scene) {
      const territories = computeProjectTerritories(mode);
      for (const n of wb.SNAP.scene.nodes) {
        let nodeTerritoryId = n.case_id;
        if (!territories.has(nodeTerritoryId)) {
          const matched = Array.from(territories.values()).find(
            (tItem) =>
              tItem.case_id === n.case_id ||
              (tItem.kind === "principle" && (n.layer === 5 || n.node_type === "principle")),
          );
          if (matched) {
            nodeTerritoryId = matched.case_id;
          }
        }
        if (nodeTerritoryId !== caseId) continue;
        const cleanId = n.node_id.replace(/^#/, "");
        const customKey = getCustomNodePosKey(cleanId, n.branch_id, mode);
        const existingPos = wb.customNodePosMap.get(customKey);
        if (existingPos) {
          startCustomNodes.push({
            customKey,
            startWx: existingPos.wx,
            startWy: existingPos.wy,
          });
        }
      }
    }
    return {
      caseId,
      mode,
      startOffsetDx: curTerr.dx,
      startOffsetDy: curTerr.dy,
      startCustomNodes,
    };
  };

  const hitTestTerritoryHeader = (
    worldX: number,
    worldY: number,
  ): WorldTerritoryHitBox | null => {
    const groundPt =
      wb.activeViewMode === "3d"
        ? wb.activeSandboxCameraRig.unprojectPointToGround(worldX, worldY)
        : null;
    for (let i = wb.renderedTerritoryHitBoxes.length - 1; i >= 0; i--) {
      const tb = wb.renderedTerritoryHitBoxes[i];
      if (hitTestTerritoryHeaderBox(tb, worldX, worldY, wb.activeViewMode, groundPt)) {
        return tb;
      }
    }
    return null;
  };

  const hitTestSourceChip = (
    worldX: number,
    worldY: number,
  ): WorldSourceChipHitBox | null => {
    for (let i = wb.renderedSourceChipHitBoxes.length - 1; i >= 0; i--) {
      const chip = wb.renderedSourceChipHitBoxes[i];
      if (
        worldX >= chip.wx &&
        worldX <= chip.wx + chip.ww &&
        worldY >= chip.wy &&
        worldY <= chip.wy + chip.wh
      ) {
        return chip;
      }
    }
    return null;
  };

  const hitTestWhatIfChip = (
    worldX: number,
    worldY: number,
  ): WorldWhatIfChipHitBox | null => {
    for (let i = wb.renderedWhatIfChipHitBoxes.length - 1; i >= 0; i--) {
      const chip = wb.renderedWhatIfChipHitBoxes[i];
      if (
        worldX >= chip.wx &&
        worldX <= chip.wx + chip.ww &&
        worldY >= chip.wy &&
        worldY <= chip.wy + chip.wh
      ) {
        return chip;
      }
    }
    return null;
  };

  const hitTestPluginChip = (
    worldX: number,
    worldY: number,
  ): WorldPluginChipHitBox | null => {
    for (let i = wb.renderedPluginChipHitBoxes.length - 1; i >= 0; i--) {
      const chip = wb.renderedPluginChipHitBoxes[i];
      if (
        worldX >= chip.wx &&
        worldX <= chip.wx + chip.ww &&
        worldY >= chip.wy &&
        worldY <= chip.wy + chip.wh
      ) {
        return chip;
      }
    }
    return null;
  };

  const syncCanvasCursor = () => {
    const isAnyDrag =
      isDragging ||
      isOrbitDragging ||
      Boolean(draggingNode) ||
      Boolean(draggingTerritory) ||
      Boolean(draggingSwimlane);
    const cursorStyle = resolveCanvasCursorStyle({
      isDraggingCanvas: isDragging,
      isOrbitDragging,
      isDraggingNode: Boolean(draggingNode),
      isDraggingTerritory: Boolean(draggingTerritory),
      isDraggingSwimlane: Boolean(draggingSwimlane),
      isHoveringSourceChip:
        wb.hoveredSourceChipKey !== null ||
        wb.hoveredWhatIfChipKey !== null ||
        wb.hoveredPluginChipKey !== null,
      isHoveringTerritoryHeader: wb.hoveredTerritoryHeaderId !== null,
      isHoveringSwimlaneHeader: wb.hoveredSwimlaneHeaderKey !== null,
      isHoveringNode: wb.hoveredNodeId !== null,
    });
    canvas.style.cursor = cursorStyle;
    if (isAnyDrag) {
      canvas.setAttribute("data-dragging", "true");
      document.body.classList.add("ks-canvas-dragging");
    } else {
      canvas.removeAttribute("data-dragging");
      document.body.classList.remove("ks-canvas-dragging");
    }
  };

  canvas.addEventListener("contextmenu", (e) => e.preventDefault());

  canvas.addEventListener("mousedown", (e) => {
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const worldMouseX = (mx - wb.panX) / wb.zoom;
    const worldMouseY = (my - wb.panY) / wb.zoom;

    // Clicking a linked `@source` pill or `what-if` pill inside an expanded node card acts as a direct button click
    if (
      e.button === 0 &&
      !e.shiftKey &&
      (hitTestSourceChip(worldMouseX, worldMouseY) ||
        hitTestWhatIfChip(worldMouseX, worldMouseY) ||
        hitTestPluginChip(worldMouseX, worldMouseY))
    ) {
      dragMoved = false;
      syncCanvasCursor();
      return;
    }

    if (e.button === 2 || e.shiftKey) {
      isOrbitDragging = true;
      dragMoved = false;
      orbitDownClientX = e.clientX;
      orbitDownClientY = e.clientY;
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      wb.orbitPivotLock = null;
      syncCanvasCursor();
      return;
    }

    // Check if pointer pressed down on a node for free node dragging (Item 4)
    if (e.button === 0) {
      for (let i = wb.renderedNodeHitBoxes.length - 1; i >= 0; i--) {
        const b = wb.renderedNodeHitBoxes[i];
        if (!b.isSelectable) continue;
        if (
          worldMouseX >= b.wx &&
          worldMouseX <= b.wx + b.ww &&
          worldMouseY >= b.wy &&
          worldMouseY <= b.wy + b.wh
        ) {
          draggingNode = {
            nodeId: b.node_id,
            branchId: b.branch_id,
            caseId: b.case_id,
            lineNumber: b.line_number,
            startClientX: e.clientX,
            startClientY: e.clientY,
            startNodeWx: b.nodeWx,
            startNodeWy: b.nodeWy,
            moved: false,
          };
          dragMoved = false;
          syncCanvasCursor();
          return;
        }
      }

      // Check if pointer pressed down on a What-If swimlane's title header bar to drag all counterfactual nodes in that swimlane
      const hitSwimlaneHdr = hitTestSwimlaneHeader(worldMouseX, worldMouseY);
      if (hitSwimlaneHdr) {
        wb.activelyDraggedSwimlaneKey = hitSwimlaneHdr.key;
        draggingSwimlane = {
          key: hitSwimlaneHdr.key,
          caseId: hitSwimlaneHdr.case_id,
          branchId: hitSwimlaneHdr.branch_id,
          pivotNodeId: hitSwimlaneHdr.pivot_node_id,
          startClientX: e.clientX,
          startClientY: e.clientY,
          snapshot: collectSwimlaneDragSnapshot(
            hitSwimlaneHdr.case_id,
            hitSwimlaneHdr.branch_id,
            wb.activeViewMode,
          ),
          moved: false,
        };
        dragMoved = false;
        syncCanvasCursor();
        return;
      }

      // Check if pointer pressed down on a territory's title header bar to drag the entire territory
      const hitTerrHeader = hitTestTerritoryHeader(worldMouseX, worldMouseY);
      if (hitTerrHeader) {
        draggingTerritory = {
          caseId: hitTerrHeader.case_id,
          relPath: hitTerrHeader.rel_path,
          title: hitTerrHeader.title,
          startClientX: e.clientX,
          startClientY: e.clientY,
          snapshot: collectTerritoryCustomNodeSnapshot(hitTerrHeader.case_id, wb.activeViewMode),
          moved: false,
        };
        dragMoved = false;
        syncCanvasCursor();
        return;
      }
    }

    isDragging = true;
    dragMoved = false;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    syncCanvasCursor();
  });

  window.addEventListener("mousemove", (e) => {
    const rect = canvas.getBoundingClientRect();

    // Active What-If Swimlane Header Dragging (moves all counterfactual nodes in the swimlane together)
    if (draggingSwimlane) {
      syncCanvasCursor();
      let dxScreen = e.clientX - draggingSwimlane.startClientX;
      let dyScreen = e.clientY - draggingSwimlane.startClientY;
      if (Math.hypot(dxScreen, dyScreen) > 4) {
        draggingSwimlane.moved = true;
        dragMoved = true;
      }
      if (draggingSwimlane.moved) {
        if (e.shiftKey) {
          if (Math.abs(dxScreen) >= Math.abs(dyScreen)) {
            dyScreen = 0;
          } else {
            dxScreen = 0;
          }
        }
        const px = dxScreen / wb.zoom;
        const py = dyScreen / wb.zoom;
        let dWx = px;
        let dWy = py;
        if (wb.activeViewMode === "3d") {
          const startWorldX = (draggingSwimlane.startClientX - rect.left - wb.panX) / wb.zoom;
          const startWorldY = (draggingSwimlane.startClientY - rect.top - wb.panY) / wb.zoom;
          const startGround = wb.activeSandboxCameraRig.unprojectPointToGround(
            startWorldX,
            startWorldY,
            1.2,
          );
          const curGround = wb.activeSandboxCameraRig.unprojectPointToGround(
            startWorldX + px,
            startWorldY + py,
            1.2,
          );
          dWx = curGround.wx - startGround.wx;
          dWy = curGround.wy - startGround.wy;
        }
        applySwimlaneDragDelta(draggingSwimlane.snapshot, dWx, dWy, wb.customNodePosMap);
        wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.35);
      }
      return;
    }

    // Active Territory Header Dragging (moves the entire document territory and all nodes inside it)
    if (draggingTerritory) {
      syncCanvasCursor();
      let dxScreen = e.clientX - draggingTerritory.startClientX;
      let dyScreen = e.clientY - draggingTerritory.startClientY;
      if (Math.hypot(dxScreen, dyScreen) > 4) {
        draggingTerritory.moved = true;
        dragMoved = true;
      }
      if (draggingTerritory.moved) {
        if (e.shiftKey) {
          if (Math.abs(dxScreen) >= Math.abs(dyScreen)) {
            dyScreen = 0;
          } else {
            dxScreen = 0;
          }
        }
        const px = dxScreen / wb.zoom;
        const py = dyScreen / wb.zoom;
        let dWx = px;
        let dWy = py;
        if (wb.activeViewMode === "3d") {
          const startWorldX = (draggingTerritory.startClientX - rect.left - wb.panX) / wb.zoom;
          const startWorldY = (draggingTerritory.startClientY - rect.top - wb.panY) / wb.zoom;
          const startGround = wb.activeSandboxCameraRig.unprojectPointToGround(
            startWorldX,
            startWorldY,
            0.5,
          );
          const curGround = wb.activeSandboxCameraRig.unprojectPointToGround(
            startWorldX + px,
            startWorldY + py,
            0.5,
          );
          dWx = curGround.wx - startGround.wx;
          dWy = curGround.wy - startGround.wy;
        }
        applyTerritoryDragDelta(draggingTerritory.snapshot, dWx, dWy);
        wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.35);
      }
      return;
    }

    // Item 4: Active Free Node Dragging (1:1 cursor tracking in both 2D and 2.5D/3D; Shift locks dominant axis)
    if (draggingNode) {
      syncCanvasCursor();
      let dxScreen = e.clientX - draggingNode.startClientX;
      let dyScreen = e.clientY - draggingNode.startClientY;
      if (Math.hypot(dxScreen, dyScreen) > 4) {
        draggingNode.moved = true;
        dragMoved = true;
      }
      if (draggingNode.moved) {
        if (e.shiftKey) {
          // Best practice: holding Shift while dragging a node constrains movement to horizontal or vertical axis
          if (Math.abs(dxScreen) >= Math.abs(dyScreen)) {
            dyScreen = 0;
          } else {
            dxScreen = 0;
          }
        }
        const px = dxScreen / wb.zoom;
        const py = dyScreen / wb.zoom;
        let dWx = px;
        let dWy = py;
        if (wb.activeViewMode === "3d") {
          // Invert the exact 3D perspective-blended ground projection so the 3D node slides 1:1 under cursor
          const startWorldX = (draggingNode.startClientX - rect.left - wb.panX) / wb.zoom;
          const startWorldY = (draggingNode.startClientY - rect.top - wb.panY) / wb.zoom;
          const startGround = wb.activeSandboxCameraRig.unprojectPointToGround(
            startWorldX,
            startWorldY,
            0,
          );
          const curGround = wb.activeSandboxCameraRig.unprojectPointToGround(
            startWorldX + px,
            startWorldY + py,
            0,
          );
          dWx = curGround.wx - startGround.wx;
          dWy = curGround.wy - startGround.wy;
        }
        const nextWx = Math.round(draggingNode.startNodeWx + dWx);
        const nextWy = Math.round(draggingNode.startNodeWy + dWy);
        const customKey = getCustomNodePosKey(
          draggingNode.nodeId,
          draggingNode.branchId,
          wb.activeViewMode,
        );
        wb.customNodePosMap.set(customKey, { wx: nextWx, wy: nextWy });
        wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.35);
      }
      return;
    }

    if (isOrbitDragging) {
      syncCanvasCursor();
      const totalDist = Math.hypot(e.clientX - orbitDownClientX, e.clientY - orbitDownClientY);
      // 5px deadzone from initial mousedown so `Shift + Click` on a node is never swallowed by micro-tremor
      if (!dragMoved && totalDist <= 5) {
        return;
      }
      if (!dragMoved) {
        dragMoved = true;
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        // Lock 3D orbit pivot at start of gesture: prioritize selected node if visible, else viewport center
        if (wb.activeViewMode === "3d") {
          const visCenterX = getVisibleCanvasCenterX(rect.width);
          const visCenterY = rect.height * 0.48;
          let lockedToSelected = false;
          if (wb.focusedNodeId) {
            const cleanFocus = wb.focusedNodeId.replace(/^#/, "");
            const focusBox = wb.renderedNodeHitBoxes.find((b) => b.node_id === cleanFocus);
            if (focusBox) {
              const proj = wb.activeSandboxCameraRig.projectPoint(
                focusBox.nodeWx,
                focusBox.nodeWy,
                0,
              );
              const sx = proj.x * wb.zoom + wb.panX;
              const sy = proj.y * wb.zoom + wb.panY;
              if (sx >= 40 && sx <= rect.width - 40 && sy >= 40 && sy <= rect.height - 40) {
                wb.orbitPivotLock = {
                  wx: focusBox.nodeWx,
                  wy: focusBox.nodeWy,
                  wz: 0,
                  anchorScreenX: sx,
                  anchorScreenY: sy,
                };
                lockedToSelected = true;
              }
            }
          }
          if (!lockedToSelected) {
            const centerCanvasX = (visCenterX - wb.panX) / wb.zoom;
            const centerCanvasY = (visCenterY - wb.panY) / wb.zoom;
            const gPt = wb.activeSandboxCameraRig.unprojectPointToGround(
              centerCanvasX,
              centerCanvasY,
            );
            wb.orbitPivotLock = {
              wx: gPt.wx,
              wy: gPt.wy,
              wz: 0,
              anchorScreenX: visCenterX,
              anchorScreenY: visCenterY,
            };
          }
        }
      }

      const dx = e.clientX - dragStartX;
      const dy = e.clientY - dragStartY;
      dragStartX = e.clientX;
      dragStartY = e.clientY;

      if (wb.activeViewMode === "2d" && e.shiftKey && e.button === 0) {
        // In 2D workflow mode, Shift + Left Drag pans locked to the dominant orthogonal axis
        const totalDx = Math.abs(e.clientX - orbitDownClientX);
        const totalDy = Math.abs(e.clientY - orbitDownClientY);
        if (totalDx >= totalDy) {
          wb.panX += dx;
          wb.targetPanX = wb.panX;
        } else {
          wb.panY += dy;
          wb.targetPanY = wb.panY;
        }
        wb.panVelX = 0;
        wb.panVelY = 0;
        wb.cameraMotionEnergy = Math.min(1.0, wb.cameraMotionEnergy + Math.hypot(dx, dy) * 0.025);
        return;
      }

      // Direct Turntable Manipulation (Three.js OrbitControls / Blender / Sketchfab convention):
      // - Horizontal (`-dx`): front/near side of the 3D turntable moves WITH the cursor (right drag -> front moves right).
      // - Vertical (`+dy` in elevation radians): uniform angular tilt speed across the entire [22°..72°] elevation range.
      wb.targetCameraYaw -= dx * 0.0055;
      const minElev = Math.asin(0.38);
      const maxElev = Math.asin(0.95);
      const curElev = Math.asin(Math.max(0.38, Math.min(0.95, wb.targetCameraPitch)));
      const nextElev = Math.max(minElev, Math.min(maxElev, curElev + dy * 0.0046));
      wb.targetCameraPitch = Math.sin(nextElev);
      wb.cameraMotionEnergy = Math.min(1.0, wb.cameraMotionEnergy + Math.hypot(dx, dy) * 0.032);
      return;
    }

    if (isDragging) {
      syncCanvasCursor();
      const dx = e.clientX - dragStartX;
      const dy = e.clientY - dragStartY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
        dragMoved = true;
      }
      wb.panX += dx;
      wb.panY += dy;
      wb.targetPanX = wb.panX;
      wb.targetPanY = wb.panY;
      wb.panVelX = 0;
      wb.panVelY = 0;
      wb.cameraMotionEnergy = Math.min(1.0, wb.cameraMotionEnergy + Math.hypot(dx, dy) * 0.025);
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      return;
    }

    // Convert screen cursor (mx, my) into world-space (wx, wy) for exact hit-testing
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const tauriInvoke = getTauriInvoke();
    if (tauriInvoke) {
      void tauriInvoke("wgpu_update_viewport_state", {
        x: e.clientX,
        y: e.clientY,
        width: window.innerWidth,
        height: window.innerHeight,
        dpr: window.devicePixelRatio || 1,
        theme: wb.SNAP?.active_theme_id ?? "maquette",
      }).catch(() => {});
    }
    const worldMouseX = (mx - wb.panX) / wb.zoom;
    const worldMouseY = (my - wb.panY) / wb.zoom;

    const hitChip = hitTestSourceChip(worldMouseX, worldMouseY);
    wb.hoveredSourceChipKey = hitChip ? hitChip.key : null;

    const hitWhatIf = hitChip ? null : hitTestWhatIfChip(worldMouseX, worldMouseY);
    wb.hoveredWhatIfChipKey = hitWhatIf ? hitWhatIf.key : null;

    const hitPlugin = hitChip || hitWhatIf ? null : hitTestPluginChip(worldMouseX, worldMouseY);
    wb.hoveredPluginChipKey = hitPlugin ? hitPlugin.key : null;

    let foundHover: string | null = hitChip
      ? hitChip.node_id
      : hitWhatIf
        ? hitWhatIf.node_id
        : hitPlugin
          ? hitPlugin.node_id
          : null;
    if (!foundHover) {
      for (let i = wb.renderedNodeHitBoxes.length - 1; i >= 0; i--) {
        const b = wb.renderedNodeHitBoxes[i];
        if (!b.isSelectable) continue;
        if (
          worldMouseX >= b.wx &&
          worldMouseX <= b.wx + b.ww &&
          worldMouseY >= b.wy &&
          worldMouseY <= b.wy + b.wh
        ) {
          foundHover = b.node_id;
          break;
        }
      }
    }
    const prevHoverNodeId = wb.hoveredNodeId;
    wb.hoveredNodeId = foundHover;
    if (prevHoverNodeId !== wb.hoveredNodeId && wb.pluginHost) {
      const hovId = wb.hoveredNodeId;
      const hovNode = hovId
        ? (wb.SNAP?.scene?.nodes.find((nd) => cleanNodeIdOf(nd.node_id) === cleanNodeIdOf(hovId)) ?? null)
        : null;
      wb.pluginHost.emitNodeHover(hovNode);
    }

    // Track hovered swimlane header and document territory so their background & header highlight smoothly on focus
    const hitSwimlaneHdr = foundHover ? null : hitTestSwimlaneHeader(worldMouseX, worldMouseY);
    wb.hoveredSwimlaneHeaderKey = hitSwimlaneHdr ? hitSwimlaneHdr.key : null;

    let foundTerritory: string | null = null;
    let foundTerritoryHeader: string | null = null;
    const hitHeaderTb =
      foundHover || hitSwimlaneHdr ? null : hitTestTerritoryHeader(worldMouseX, worldMouseY);
    if (hitSwimlaneHdr) {
      foundTerritory = hitSwimlaneHdr.case_id;
    } else if (hitHeaderTb) {
      foundTerritory = hitHeaderTb.case_id;
      foundTerritoryHeader = hitHeaderTb.case_id;
    } else {
      for (let i = wb.renderedTerritoryHitBoxes.length - 1; i >= 0; i--) {
        const tb = wb.renderedTerritoryHitBoxes[i];
        if (!tb.isSelectable) continue;
        if (
          worldMouseX >= tb.wx &&
          worldMouseX <= tb.wx + tb.ww &&
          worldMouseY >= tb.wy &&
          worldMouseY <= tb.wy + tb.wh
        ) {
          foundTerritory = tb.case_id;
          break;
        }
      }
    }
    wb.hoveredTerritoryId = foundTerritory;
    wb.hoveredTerritoryHeaderId = foundTerritoryHeader;
    syncCanvasCursor();
  });

  canvas.addEventListener("mouseleave", () => {
    if (
      !isDragging &&
      !isOrbitDragging &&
      !draggingNode &&
      !draggingTerritory &&
      !draggingSwimlane
    ) {
      const prevHoverNodeId = wb.hoveredNodeId;
      wb.hoveredNodeId = null;
      if (prevHoverNodeId !== null && wb.pluginHost) {
        wb.pluginHost.emitNodeHover(null);
      }
      wb.hoveredTerritoryId = null;
      wb.hoveredTerritoryHeaderId = null;
      wb.hoveredSwimlaneHeaderKey = null;
      wb.hoveredSourceChipKey = null;
      wb.hoveredWhatIfChipKey = null;
      wb.hoveredPluginChipKey = null;
      syncCanvasCursor();
    }
  });

  window.addEventListener("mouseup", () => {
    if (draggingSwimlane) {
      if (draggingSwimlane.moved) {
        saveCustomNodePositionsToStorage();
      }
      draggingSwimlane = null;
      wb.activelyDraggedSwimlaneKey = null;
    }
    if (draggingTerritory) {
      if (draggingTerritory.moved) {
        saveCustomNodePositionsToStorage();
      }
      draggingTerritory = null;
    }
    if (draggingNode) {
      if (draggingNode.moved) {
        saveCustomNodePositionsToStorage();
      }
      draggingNode = null;
    }
    if ((isDragging || isOrbitDragging) && dragMoved) {
      saveCanvasViewportStateToStorage();
    }
    if (isOrbitDragging && dragMoved) {
      void callIpc("set_camera_orbit", {
        yaw: wb.targetCameraYaw,
        pitch: wb.targetCameraPitch,
      });
    }
    isDragging = false;
    isOrbitDragging = false;
    syncCanvasCursor();
  });

  window.addEventListener("blur", () => {
    draggingSwimlane = null;
    wb.activelyDraggedSwimlaneKey = null;
    draggingTerritory = null;
    draggingNode = null;
    isDragging = false;
    isOrbitDragging = false;
    syncCanvasCursor();
  });

  // Zoom around mouse cursor position with continuous logarithmic impulse & critically-damped spring
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;

      wb.zoomAnchorScreenX = mx;
      wb.zoomAnchorScreenY = my;
      wb.zoomPivotAroundCursor = true;
      wb.isCameraResettingOrbit = false;
      const springState: ZoomDampingSpringState = {
        zoom: wb.zoom,
        targetZoom: wb.targetZoom,
        logZoomVelocity: wb.logZoomVelocity,
        panX: wb.panX,
        panY: wb.panY,
        targetPanX: wb.targetPanX,
        targetPanY: wb.targetPanY,
        panVelX: wb.panVelX,
        panVelY: wb.panVelY,
        anchorScreenX: wb.zoomAnchorScreenX,
        anchorScreenY: wb.zoomAnchorScreenY,
        pivotAroundAnchor: true,
      };
      wb.targetZoom = applyWheelZoomImpulse(
        springState,
        e.deltaY,
        e.deltaMode,
        mx,
        my,
        e.ctrlKey || e.metaKey,
      );
      wb.cameraMotionEnergy = Math.min(
        1.0,
        wb.cameraMotionEnergy + Math.min(0.28, Math.abs(e.deltaY) * 0.006),
      );
      saveCanvasViewportStateToStorage();

      const zoomLabel = document.getElementById("canvas-zoom-label");
      if (zoomLabel) {
        zoomLabel.textContent = `${Math.round(wb.targetZoom * 100)}%`;
      }
    },
    { passive: false },
  );

  canvas.addEventListener("click", (e) => {
    if (dragMoved) return;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    const worldMouseX = (mx - wb.panX) / wb.zoom;
    const worldMouseY = (my - wb.panY) / wb.zoom;

    // 1. Clicking a linked `@source` pill inside an expanded node card opens the source doc in the right drawer
    const hitChip = hitTestSourceChip(worldMouseX, worldMouseY);
    if (hitChip) {
      e.stopPropagation();
      void openSourceCitation(hitChip.raw_source, hitChip.node_id);
      return;
    }

    // 1.5 Clicking a `what-if` badge or expanded What-If action chip switches branch / opens bottom dock or modal
    const hitWhatIf = hitTestWhatIfChip(worldMouseX, worldMouseY);
    if (hitWhatIf) {
      e.stopPropagation();
      if (hitWhatIf.action === "append-step") {
        setActiveBottomDockTab("what-if");
        applyBottomDockOpenState("click_inside");
        openWhatIfStepModal({
          branchId: hitWhatIf.branch_id,
          defaultTargetNodeId: hitWhatIf.node_id,
        });
      } else if (hitWhatIf.action === "create-branch") {
        setActiveBottomDockTab("what-if");
        applyBottomDockOpenState("click_inside");
        openCreateWhatIfModal(hitWhatIf.node_id);
      } else if (hitWhatIf.action === "switch-main") {
        setActiveBottomDockTab("what-if");
        applyBottomDockOpenState("click_inside");
        wb.showAllWhatIfBranches = false;
        void callIpc("set_active_branch", {
          branch_id: "main",
          compare_with_main: true,
        }).then(() => {
          renderWhatIfBottomDock(true);
          focusWhatIfScenarioOnCanvas({
            kind: "main",
            pivotNodeId: hitWhatIf.node_id,
          });
        });
        showToast(t("whatif.mainBranch"), "WHAT-IF");
      } else {
        setActiveBottomDockTab("what-if");
        applyBottomDockOpenState("click_inside");
        const nextBranch =
          !wb.showAllWhatIfBranches && wb.SNAP?.active_branch_id === hitWhatIf.branch_id
            ? "main"
            : hitWhatIf.branch_id;
        wb.showAllWhatIfBranches = false;
        void callIpc("set_active_branch", {
          branch_id: nextBranch,
          compare_with_main: true,
        }).then(() => {
          renderWhatIfBottomDock(true);
          focusWhatIfScenarioOnCanvas(
            nextBranch === "main"
              ? { kind: "main", pivotNodeId: hitWhatIf.node_id }
              : { kind: "branch", branchId: nextBranch, pivotNodeId: hitWhatIf.node_id },
          );
        });
        showToast(
          nextBranch === "main"
            ? t("whatif.mainBranch")
            : `${t("whatif.branchSummaryPrefix")}${nextBranch}`,
          "WHAT-IF",
        );
      }
      return;
    }

    // 1.6 Clicking a plugin action chip on an expanded node card invokes the plugin's action
    const hitPlugin = hitTestPluginChip(worldMouseX, worldMouseY);
    if (hitPlugin) {
      e.stopPropagation();
      void hitPlugin.onActivate();
      return;
    }

    for (let i = wb.renderedNodeHitBoxes.length - 1; i >= 0; i--) {
      const b = wb.renderedNodeHitBoxes[i];
      if (!b.isSelectable) continue;
      if (
        worldMouseX >= b.wx &&
        worldMouseX <= b.wx + b.ww &&
        worldMouseY >= b.wy &&
        worldMouseY <= b.wy + b.wh
      ) {
        // Normal Click (`!e.shiftKey`) -> Selects ONLY the clicked node (`selectedNodeIds = [b.node_id]`),
        // without permanently pinning its detail card once hover leaves (`pinnedDetailNodeIds = []`).
        // `Shift + Click` (`e.shiftKey`) -> Multi-Select (`多选`): toggles/adds `b.node_id` in `selectedNodeIds`
        // AND pins all selected nodes' expanded detail cards open (`pinnedDetailNodeIds`), NEVER lighting up unselected nodes!
        const isShiftClick = Boolean(e.shiftKey);
        const nextSel = applyCanvasNodeSelection(
          getCurrentCanvasSelectionState(),
          b.node_id,
          isShiftClick,
        );
        syncCanvasSelectionState(nextSel);
        wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.52);
        if (nextSel.focusedNodeId === b.node_id.replace(/^#/, "")) {
          void selectNodeOnCanvas(b.case_id, b.line_number, b.node_id, false, isShiftClick, true);
        } else {
          renderSourceAndProvenanceBar();
          updateFloatingNodeInspector();
        }
        renderAgentContextBar();
        if (wb.rightPanelView === "doc") {
          const count = wb.selectedNodeIds.size;
          showToast(
            count > 1
              ? `${count} NODES · #${Array.from(wb.selectedNodeIds).join(", #")}`
              : isShiftClick
                ? `#${b.node_id} · L${b.line_number} · PINNED`
                : `#${b.node_id} · L${b.line_number}`,
            count > 1 ? "MULTI" : "NODE",
          );
        }
        return;
      }
    }

    const clickedSwimlaneHeader = hitTestSwimlaneHeader(worldMouseX, worldMouseY);
    if (clickedSwimlaneHeader) {
      e.stopPropagation();
      setActiveBottomDockTab("what-if");
      applyBottomDockOpenState("click_inside");
      const nextBranch =
        !wb.showAllWhatIfBranches && wb.SNAP?.active_branch_id === clickedSwimlaneHeader.branch_id
          ? "main"
          : clickedSwimlaneHeader.branch_id;
      const swimlanePivot = getResolvedWhatIfDetails().find(
        (d) => d.branch_id === clickedSwimlaneHeader.branch_id,
      )?.pivot_node_id;
      wb.showAllWhatIfBranches = false;
      void callIpc("set_active_branch", {
        branch_id: nextBranch,
        compare_with_main: true,
      }).then(() => {
        renderWhatIfBottomDock(true);
        focusWhatIfScenarioOnCanvas(
          nextBranch === "main"
            ? { kind: "main", pivotNodeId: swimlanePivot }
            : { kind: "branch", branchId: nextBranch, pivotNodeId: swimlanePivot },
        );
      });
      showToast(
        nextBranch === "main"
          ? t("whatif.mainBranch")
          : `${t("whatif.branchSummaryPrefix")}${nextBranch}`,
        "WHAT-IF",
      );
      return;
    }

    const clickedTerritoryHeader = hitTestTerritoryHeader(worldMouseX, worldMouseY);
    if (clickedTerritoryHeader) {
      wb.pluginHost?.emitTerritoryClick({
        caseId: clickedTerritoryHeader.case_id,
        relPath: clickedTerritoryHeader.rel_path,
      });
      // Do not center or pan the camera on territory title click so zoomed viewports never lose context
      void callIpc("open_markdown_file", { rel_path: clickedTerritoryHeader.rel_path });
      expandRightDrawer();
      showToast(clickedTerritoryHeader.title, "DOCUMENT");
      return;
    }

    // Clicking empty canvas space clears node selection (`selectedNodeIds`, `pinnedDetailNodeIds`, `focusedNodeId`)
    // so highlight smoothly transitions back to neutral without collapsing the content-area right drawer.
    setSingleCanvasNodeSelection(null);
    renderAgentContextBar();
    renderSourceAndProvenanceBar();
  });

  let animTick = 0;
  let lastFrameTimeMs = 0;

  function renderFrame(nowMs = performance.now()) {
    if (wb.systemTrayUiState.runtimeMode === "headless_mcp") {
      lastFrameTimeMs = nowMs;
      requestAnimationFrame(renderFrame);
      return;
    }
    const dt =
      lastFrameTimeMs > 0
        ? Math.max(0.004, Math.min(0.033, (nowMs - lastFrameTimeMs) * 0.001))
        : 1 / 60;
    lastFrameTimeMs = nowMs;
    animTick += dt;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas!.getBoundingClientRect();
    if (
      canvas!.width !== Math.floor(rect.width * dpr) ||
      canvas!.height !== Math.floor(rect.height * dpr)
    ) {
      canvas!.width = Math.floor(rect.width * dpr);
      canvas!.height = Math.floor(rect.height * dpr);
    }

    const w = rect.width;
    const h = rect.height;
    const visCenterX = getVisibleCanvasCenterX(w);
    const visCenterY = h * 0.48;

    // Measure camera velocity before updating spring positions to drive 3D edge & particle reveal/fade
    const panVel = Math.hypot(wb.targetPanX - wb.panX, wb.targetPanY - wb.panY);
    const zoomVel = Math.abs(wb.targetZoom - wb.zoom) * 320;
    const orbitVel =
      (Math.abs(wb.targetCameraYaw - wb.cameraYaw) + Math.abs(wb.targetCameraPitch - wb.cameraPitch)) * 480;
    const instantVel = Math.min(1.0, (panVel + zoomVel + orbitVel) * 0.025);
    wb.cameraMotionEnergy = Math.max(instantVel, wb.cameraMotionEnergy * 0.93);
    if (wb.cameraMotionEnergy < 0.004) {
      wb.cameraMotionEnergy = 0;
    }

    // Step critically-damped log-zoom spring & focal-anchor pan pivot (`ζ = 1.0`, zero cursor drift!)
    const springState: ZoomDampingSpringState = {
      zoom: wb.zoom,
      targetZoom: wb.targetZoom,
      logZoomVelocity: wb.logZoomVelocity,
      panX: wb.panX,
      panY: wb.panY,
      targetPanX: wb.targetPanX,
      targetPanY: wb.targetPanY,
      panVelX: wb.panVelX,
      panVelY: wb.panVelY,
      anchorScreenX: wb.zoomAnchorScreenX,
      anchorScreenY: wb.zoomAnchorScreenY,
      pivotAroundAnchor: wb.zoomPivotAroundCursor,
    };
    const prevZoomBeforeStep = wb.zoom;
    const { isZooming } = stepCriticallyDampedZoomSpring(springState, dt, 14.5, 16.0);
    wb.zoom = springState.zoom;
    wb.logZoomVelocity = springState.logZoomVelocity;
    wb.panX = springState.panX;
    wb.panY = springState.panY;
    wb.targetPanX = springState.targetPanX;
    wb.targetPanY = springState.targetPanY;
    wb.panVelX = springState.panVelX;
    wb.panVelY = springState.panVelY;

    if (isZooming || Math.round(prevZoomBeforeStep * 100) !== Math.round(wb.zoom * 100)) {
      const zoomLabel = document.getElementById("canvas-zoom-label");
      if (zoomLabel) {
        zoomLabel.textContent = `${Math.round(wb.zoom * 100)}%`;
      }
    }

    // Step camera orbit yaw/pitch and keep the locked 3D pivot (selected node or viewport center) anchored at 0.00px drift
    const prevYaw = wb.cameraYaw;
    const prevPitch = wb.cameraPitch;
    const orbitAlpha = 1 - Math.exp(-10.5 * dt);
    wb.cameraYaw += (wb.targetCameraYaw - wb.cameraYaw) * orbitAlpha;
    wb.cameraPitch += (wb.targetCameraPitch - wb.cameraPitch) * orbitAlpha;

    const nextRig = new KeystaveCameraRig3D({
      yaw: wb.cameraYaw,
      pitch: wb.cameraPitch,
      lookAtX: wb.activeSandboxLookAtX,
      lookAtY: wb.activeSandboxLookAtY,
      orthoBlend: 0.42,
      aspectRatio: w / Math.max(1, h),
    });

    const isOrbitMoving =
      Math.abs(wb.cameraYaw - prevYaw) > 1e-6 || Math.abs(wb.cameraPitch - prevPitch) > 1e-6;
    if (wb.activeViewMode === "3d" && isOrbitMoving && !wb.isCameraResettingOrbit) {
      if (wb.orbitPivotLock) {
        const nextProj = nextRig.projectPoint(
          wb.orbitPivotLock.wx,
          wb.orbitPivotLock.wy,
          wb.orbitPivotLock.wz,
        );
        wb.panX = wb.orbitPivotLock.anchorScreenX - nextProj.x * wb.zoom;
        wb.panY = wb.orbitPivotLock.anchorScreenY - nextProj.y * wb.zoom;
        wb.targetPanX = wb.panX;
        wb.targetPanY = wb.panY;
        wb.panVelX = 0;
        wb.panVelY = 0;
      } else {
        const centerCanvasX = (visCenterX - wb.panX) / wb.zoom;
        const centerCanvasY = (visCenterY - wb.panY) / wb.zoom;
        const rawGround = wb.activeSandboxCameraRig.unprojectPointToGround(
          centerCanvasX,
          centerCanvasY,
        );
        const clampedWx = Math.max(
          wb.activeSandboxLookAtX - 1400,
          Math.min(wb.activeSandboxLookAtX + 1400, rawGround.wx),
        );
        const clampedWy = Math.max(
          wb.activeSandboxLookAtY - 1400,
          Math.min(wb.activeSandboxLookAtY + 1400, rawGround.wy),
        );
        const prevProj = wb.activeSandboxCameraRig.projectPoint(clampedWx, clampedWy, 0);
        const nextProj = nextRig.projectPoint(clampedWx, clampedWy, 0);
        const dxScreen = (nextProj.x - prevProj.x) * wb.zoom;
        const dyScreen = (nextProj.y - prevProj.y) * wb.zoom;
        wb.panX -= dxScreen;
        wb.panY -= dyScreen;
        wb.targetPanX -= dxScreen;
        wb.targetPanY -= dyScreen;
      }
    } else if (
      !isOrbitDragging &&
      Math.abs(wb.targetCameraYaw - wb.cameraYaw) < 1e-4 &&
      Math.abs(wb.targetCameraPitch - wb.cameraPitch) < 1e-4
    ) {
      wb.orbitPivotLock = null;
      wb.isCameraResettingOrbit = false;
    }
    wb.activeSandboxCameraRig = nextRig;

    wb.viewDimTransitionState = stepViewDimensionTransition(
      wb.viewDimTransitionState,
      wb.activeViewMode,
      dt,
      0.3,
    );
    wb.modeMorph =
      wb.activeViewMode === "3d"
        ? wb.viewDimTransitionState.toAlpha
        : 1.0 - wb.viewDimTransitionState.toAlpha;
    wb.lastFrameDt = dt;

    const rawTheme = wb.SNAP?.active_theme_id ?? "maquette";
    const { activeTheme: theme } = stepThemeTransition(rawTheme, dt);

    const renderModeLayerToCtx = (
      targetCtx: CanvasRenderingContext2D,
      mode: "2d" | "3d",
      layerPanX: number,
      layerPanY: number,
      layerZoom: number,
      layerRig: KeystaveCameraRig3D,
    ) => {
      const savedPanX = wb.panX;
      const savedPanY = wb.panY;
      const savedZoom = wb.zoom;
      const savedRig = wb.activeSandboxCameraRig;
      wb.panX = layerPanX;
      wb.panY = layerPanY;
      wb.zoom = layerZoom;
      wb.activeSandboxCameraRig = layerRig;
      try {
        targetCtx.save();
        targetCtx.scale(dpr, dpr);
        drawScreenBackdrop(targetCtx, w, h, theme, mode, animTick);
        targetCtx.save();
        targetCtx.translate(layerPanX, layerPanY);
        targetCtx.scale(layerZoom, layerZoom);
        if (wb.SNAP && wb.SNAP.scene) {
          if (mode === "2d") {
            render2DWorkflowScene(
              targetCtx,
              theme,
              animTick,
              draggingNode?.nodeId ?? null,
              w,
              h,
              draggingTerritory?.caseId ?? draggingSwimlane?.caseId ?? null,
            );
          } else {
            render3DIsometricSandboxScene(
              targetCtx,
              theme,
              animTick,
              w,
              h,
              draggingNode?.nodeId ?? null,
              draggingTerritory?.caseId ?? draggingSwimlane?.caseId ?? null,
            );
          }
        }
        targetCtx.restore();
        targetCtx.restore();
      } finally {
        wb.panX = savedPanX;
        wb.panY = savedPanY;
        wb.zoom = savedZoom;
        wb.activeSandboxCameraRig = savedRig;
      }
    };

    if (
      wb.viewDimTransitionState.isTransitioning &&
      wb.viewDimTransitionState.fromMode !== wb.viewDimTransitionState.toMode
    ) {
      // Option C: Stage Depth Zoom-Through & Crossfade Transition (`景深缩放穿云过渡`)
      const outXf = computeZoomThroughLayerTransform(
        wb.transitionOutgoingPanX,
        wb.transitionOutgoingPanY,
        wb.transitionOutgoingZoom,
        visCenterX,
        visCenterY,
        wb.viewDimTransitionState.fromScale,
      );
      const inXf = computeZoomThroughLayerTransform(
        wb.panX,
        wb.panY,
        wb.zoom,
        visCenterX,
        visCenterY,
        wb.viewDimTransitionState.toScale,
      );

      // 1. Render receding/ascending outgoing dimension layer onto main canvas
      renderModeLayerToCtx(
        ctx!,
        wb.viewDimTransitionState.fromMode,
        outXf.panX,
        outXf.panY,
        outXf.zoom,
        wb.transitionOutgoingRig ?? wb.activeSandboxCameraRig,
      );

      // 2. Render incoming dimension layer onto offscreen buffer and cross-dissolve on top
      if (!offscreenTransitionCanvas && typeof document !== "undefined") {
        offscreenTransitionCanvas = document.createElement("canvas");
        offscreenTransitionCtx = offscreenTransitionCanvas.getContext("2d");
      }
      if (offscreenTransitionCanvas && offscreenTransitionCtx) {
        const pxW = canvas!.width || Math.round(w * dpr);
        const pxH = canvas!.height || Math.round(h * dpr);
        if (
          offscreenTransitionCanvas.width !== pxW ||
          offscreenTransitionCanvas.height !== pxH
        ) {
          offscreenTransitionCanvas.width = pxW;
          offscreenTransitionCanvas.height = pxH;
        }
        offscreenTransitionCtx.setTransform(1, 0, 0, 1, 0, 0);
        offscreenTransitionCtx.clearRect(0, 0, pxW, pxH);
        renderModeLayerToCtx(
          offscreenTransitionCtx,
          wb.viewDimTransitionState.toMode,
          inXf.panX,
          inXf.panY,
          inXf.zoom,
          wb.activeSandboxCameraRig,
        );

        ctx!.save();
        ctx!.setTransform(1, 0, 0, 1, 0, 0);
        ctx!.globalAlpha = wb.viewDimTransitionState.toAlpha;
        ctx!.drawImage(offscreenTransitionCanvas, 0, 0);
        ctx!.restore();
      } else {
        renderModeLayerToCtx(
          ctx!,
          wb.viewDimTransitionState.toMode,
          inXf.panX,
          inXf.panY,
          inXf.zoom,
          wb.activeSandboxCameraRig,
        );
      }

      // 3. Subtle radial atmospheric cloud/depth sheen (`穿云景深雾化光晕`) at peak zoom-through
      if (wb.viewDimTransitionState.cloudVeilAlpha > 0.005) {
        ctx!.save();
        ctx!.scale(dpr, dpr);
        const veilR = Math.hypot(w, h) * 0.62;
        const grad = ctx!.createRadialGradient(
          visCenterX,
          visCenterY,
          veilR * 0.08,
          visCenterX,
          visCenterY,
          veilR,
        );
        const veilA = wb.viewDimTransitionState.cloudVeilAlpha;
        grad.addColorStop(0.0, `rgba(129, 140, 248, ${(veilA * 0.45).toFixed(3)})`);
        grad.addColorStop(0.55, `rgba(56, 189, 248, ${(veilA * 0.22).toFixed(3)})`);
        grad.addColorStop(1.0, `rgba(9, 11, 18, ${(veilA * 0.85).toFixed(3)})`);
        ctx!.fillStyle = grad;
        ctx!.fillRect(0, 0, w, h);
        ctx!.restore();
      }
    } else {
      renderModeLayerToCtx(ctx!, wb.activeViewMode, wb.panX, wb.panY, wb.zoom, wb.activeSandboxCameraRig);
    }
    requestAnimationFrame(renderFrame);
  }

  requestAnimationFrame(renderFrame);
}
