// Canvas mouse move: drag updates, pan / orbit, and hover state for nodes, territories and chips.
import { applySwimlaneDragDelta } from "../../../diffAndWhatIf.ts";
import { findSnapNode, hideCanvasHoverTooltip, showCanvasHoverTooltip } from "../../core/dom.ts";
import { isVolumetric3DSceneActive, wb } from "../../core/state.ts";
import { leftSidebarVisibleWidth } from "../../drawer/drawerMetrics.ts";
import { applyTerritoryDragDelta, getCustomNodePosKey } from "../customPositions.ts";
import {
  type CanvasNodeAnchorBox,
  notifyCanvasNodePointerHover,
  notifyCanvasNodePointerLeave,
  suppressHoverPeekForGesture,
} from "../detailCard/nodeDetailStore.ts";
import { findNodeHitBox, nodeSelectionKey, selectionBranchId } from "../nodeIdentity.ts";
import { formatEdgeBundleTooltip } from "../edgeBundleBadges.ts";
import {
  type CachedCanvasRect,
  getCachedCanvasBoundingRect,
  getVisibleCanvasCenterX,
} from "../sceneBounds.ts";
import {
  hitTestCardEntityChip,
  hitTestCardRelation,
  hitTestCardTooltip,
  hitTestEdgeBundleBadge,
  hitTestPluginChip,
  hitTestSourceChip,
  hitTestSwimlaneHeader,
  hitTestTerritoryHeader,
  hitTestWhatIfChip,
  resolveBundleDocumentTitle,
} from "./canvasHitTests.ts";
import type { CanvasPointerState } from "./pointerState.ts";

/** Syncs `#ks-canvas-tooltip` and `canvas.title` for truncated/omitted detail-card or header text under the pointer. */
export function syncCanvasHoverTooltip(
  canvas: HTMLCanvasElement,
  pointer: CanvasPointerState,
  rect: CachedCanvasRect = getCachedCanvasBoundingRect(canvas),
) {
  if (
    !pointer.isPointerOnCanvas ||
    pointer.boxSelectArmed ||
    pointer.isDragging ||
    pointer.isOrbitDragging ||
    pointer.draggingNode ||
    pointer.draggingTerritory ||
    pointer.draggingSwimlane
  ) {
    wb.hoveredCardTooltipKey = null;
    hideCanvasHoverTooltip(canvas);
    return;
  }
  const mx = pointer.lastClientX - rect.left;
  const my = pointer.lastClientY - rect.top;
  const worldMouseX = (mx - wb.panX) / wb.zoom;
  const worldMouseY = (my - wb.panY) / wb.zoom;
  const hitTooltip = hitTestCardTooltip(worldMouseX, worldMouseY);
  if (hitTooltip) {
    wb.hoveredCardTooltipKey = hitTooltip.key;
    showCanvasHoverTooltip(canvas, hitTooltip.text, pointer.lastClientX, pointer.lastClientY);
    return;
  }
  wb.hoveredCardTooltipKey = null;
  if (!wb.hoveredNodeId) {
    const hitBundle = hitTestEdgeBundleBadge(worldMouseX, worldMouseY);
    if (hitBundle) {
      const tipText = formatEdgeBundleTooltip({
        docA: resolveBundleDocumentTitle(hitBundle.caseA),
        docB: resolveBundleDocumentTitle(hitBundle.caseB),
        count: hitBundle.count,
        relationCounts: hitBundle.relationCounts,
        lang: wb.currentLang,
      });
      showCanvasHoverTooltip(canvas, tipText, pointer.lastClientX, pointer.lastClientY);
      return;
    }
    const hitSwimlaneHdr = hitTestSwimlaneHeader(worldMouseX, worldMouseY);
    if (hitSwimlaneHdr?.titleTruncated && hitSwimlaneHdr.title) {
      showCanvasHoverTooltip(canvas, hitSwimlaneHdr.title, pointer.lastClientX, pointer.lastClientY);
      return;
    }
    const hitHeaderTb = hitTestTerritoryHeader(worldMouseX, worldMouseY);
    if (hitHeaderTb?.clusterSummaryTooltip) {
      showCanvasHoverTooltip(
        canvas,
        hitHeaderTb.clusterSummaryTooltip,
        pointer.lastClientX,
        pointer.lastClientY,
      );
      return;
    }
    if (hitHeaderTb?.titleTruncated && hitHeaderTb.title) {
      showCanvasHoverTooltip(canvas, hitHeaderTb.title, pointer.lastClientX, pointer.lastClientY);
      return;
    }
  }
  hideCanvasHoverTooltip(canvas);
}

/** Mouse move applies the active drag / pan / orbit, or updates hover targets and the cursor. */
export function wireCanvasMouseMove(
  canvas: HTMLCanvasElement,
  syncCanvasCursor: () => void,
  pointer: CanvasPointerState,
) {
  let prevMoveClientX = 0;
  let prevMoveClientY = 0;
  let prevMoveTimeMs = 0;

  window.addEventListener("mousemove", (e) => {
    if (pointer.boxSelectArmed) return;
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    const dtMoveMs = prevMoveTimeMs > 0 ? Math.max(1, now - prevMoveTimeMs) : 16;
    const speedPxPerMs =
      prevMoveTimeMs > 0
        ? Math.hypot(e.clientX - prevMoveClientX, e.clientY - prevMoveClientY) / dtMoveMs
        : 0;
    prevMoveClientX = e.clientX;
    prevMoveClientY = e.clientY;
    prevMoveTimeMs = now;

    // Built-in `<canvas>` listeners stay dormant when a plugin `canvas.view` owns the stage
    // so moving over plugin DOM never wipes `wb.hoveredNodeId` or Hover Peek out of band.
    const hasActiveBuiltinDrag = Boolean(
      pointer.draggingSwimlane ||
        pointer.draggingTerritory ||
        pointer.draggingNode ||
        pointer.isOrbitDragging ||
        pointer.isDragging,
    );
    if (wb.activeCanvasViewId !== "builtin" && !hasActiveBuiltinDrag) {
      return;
    }

    const rect = getCachedCanvasBoundingRect(canvas);
    pointer.lastClientX = e.clientX;
    pointer.lastClientY = e.clientY;
    pointer.isPointerOnCanvas =
      e.target === canvas &&
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom;

    // Active What-If Swimlane Header Dragging (moves all counterfactual nodes in the swimlane together)
    if (pointer.draggingSwimlane) {
      suppressHoverPeekForGesture(0);
      wb.hoveredCardTooltipKey = null;
      hideCanvasHoverTooltip(canvas);
      syncCanvasCursor();
      let dxScreen = e.clientX - pointer.draggingSwimlane.startClientX;
      let dyScreen = e.clientY - pointer.draggingSwimlane.startClientY;
      if (Math.hypot(dxScreen, dyScreen) > 4) {
        pointer.draggingSwimlane.moved = true;
        pointer.dragMoved = true;
      }
      if (pointer.draggingSwimlane.moved) {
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
          const startWorldX = (pointer.draggingSwimlane.startClientX - rect.left - wb.panX) / wb.zoom;
          const startWorldY = (pointer.draggingSwimlane.startClientY - rect.top - wb.panY) / wb.zoom;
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
        applySwimlaneDragDelta(pointer.draggingSwimlane.snapshot, dWx, dWy, wb.customNodePosMap);
        wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.35);
      }
      return;
    }

    // Active Territory Header Dragging (moves the entire document territory and all nodes inside it)
    if (pointer.draggingTerritory) {
      suppressHoverPeekForGesture(0);
      wb.hoveredCardTooltipKey = null;
      hideCanvasHoverTooltip(canvas);
      syncCanvasCursor();
      let dxScreen = e.clientX - pointer.draggingTerritory.startClientX;
      let dyScreen = e.clientY - pointer.draggingTerritory.startClientY;
      if (Math.hypot(dxScreen, dyScreen) > 4) {
        pointer.draggingTerritory.moved = true;
        pointer.dragMoved = true;
      }
      if (pointer.draggingTerritory.moved) {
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
          if (
            isVolumetric3DSceneActive() &&
            pointer.draggingTerritory.anchorWx !== undefined &&
            pointer.draggingTerritory.anchorWy !== undefined
          ) {
            const delta3d = wb.activeSandboxCameraRig.unprojectScreenDeltaAt3DPoint(
              px,
              py,
              pointer.draggingTerritory.anchorWx,
              pointer.draggingTerritory.anchorWy,
              pointer.draggingTerritory.anchorWz ?? 0,
              false,
            );
            dWx = delta3d.dWx;
            dWy = delta3d.dWy;
          } else {
            const startWorldX = (pointer.draggingTerritory.startClientX - rect.left - wb.panX) / wb.zoom;
            const startWorldY = (pointer.draggingTerritory.startClientY - rect.top - wb.panY) / wb.zoom;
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
        }
        applyTerritoryDragDelta(pointer.draggingTerritory.snapshot, dWx, dWy);
        wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.35);
      }
      return;
    }

    // Item 4: Active Free Node Dragging (1:1 cursor tracking in both 2D and 2.5D/3D; Shift locks dominant axis)
    if (pointer.draggingNode) {
      if (pointer.draggingNode.moved) {
        suppressHoverPeekForGesture(0);
      }
      wb.hoveredCardTooltipKey = null;
      hideCanvasHoverTooltip(canvas);
      let dxScreen = e.clientX - pointer.draggingNode.startClientX;
      let dyScreen = e.clientY - pointer.draggingNode.startClientY;
      if (Math.hypot(dxScreen, dyScreen) > 4) {
        pointer.draggingNode.moved = true;
        pointer.dragMoved = true;
      }
      syncCanvasCursor();
      if (pointer.draggingNode.moved) {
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
        let dWz = 0;
        const customKey = getCustomNodePosKey(
          pointer.draggingNode.nodeId,
          pointer.draggingNode.branchId,
          wb.activeViewMode,
        );
        if (wb.activeViewMode === "3d") {
          const volDrag =
            isVolumetric3DSceneActive() ||
            e.altKey ||
            Math.abs(pointer.draggingNode.startNodeWz) > 1;
          if (volDrag) {
            const delta3d = wb.activeSandboxCameraRig.unprojectScreenDeltaAt3DPoint(
              px,
              py,
              pointer.draggingNode.startNodeWx,
              pointer.draggingNode.startNodeWy,
              pointer.draggingNode.startNodeWz,
              e.altKey,
            );
            dWx = delta3d.dWx;
            dWy = delta3d.dWy;
            dWz = delta3d.dWz;
          } else {
            // Invert the exact 3D perspective-blended ground projection so the 3D node slides 1:1 under cursor
            const startWorldX = (pointer.draggingNode.startClientX - rect.left - wb.panX) / wb.zoom;
            const startWorldY = (pointer.draggingNode.startClientY - rect.top - wb.panY) / wb.zoom;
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
        }
        const nextWx = Math.round(pointer.draggingNode.startNodeWx + dWx);
        const nextWy = Math.round(pointer.draggingNode.startNodeWy + dWy);
        const nextWz = Math.round(pointer.draggingNode.startNodeWz + dWz);
        if (
          wb.activeViewMode === "3d" &&
          (isVolumetric3DSceneActive() || e.altKey || Math.abs(nextWz) > 0)
        ) {
          wb.customNodePosMap.set(customKey, { wx: nextWx, wy: nextWy, wz: nextWz });
        } else {
          wb.customNodePosMap.set(customKey, { wx: nextWx, wy: nextWy });
        }
        wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.35);
      }
      return;
    }

    if (pointer.isOrbitDragging) {
      if (pointer.dragMoved) {
        suppressHoverPeekForGesture(0);
      }
      wb.hoveredCardTooltipKey = null;
      hideCanvasHoverTooltip(canvas);
      syncCanvasCursor();
      const totalDist = Math.hypot(e.clientX - pointer.orbitDownClientX, e.clientY - pointer.orbitDownClientY);
      // 5px deadzone from initial mousedown so `Shift + Click` on a node is never swallowed by micro-tremor
      if (!pointer.dragMoved && totalDist <= 5) {
        return;
      }
      if (!pointer.dragMoved) {
        pointer.dragMoved = true;
        const deadzoneRatio = 5 / Math.max(5, totalDist);
        pointer.dragStartX =
          pointer.orbitDownClientX + (e.clientX - pointer.orbitDownClientX) * deadzoneRatio;
        pointer.dragStartY =
          pointer.orbitDownClientY + (e.clientY - pointer.orbitDownClientY) * deadzoneRatio;
        wb.isCameraResettingOrbit = false;
        // Lock 3D orbit pivot at start of gesture: prioritize selected node if visible, else viewport center
        if (wb.activeViewMode === "3d") {
          const leftInset = leftSidebarVisibleWidth(rect.width);
          const visCenterX = getVisibleCanvasCenterX(rect.width, leftInset);
          const visCenterY = rect.height * 0.48;
          let lockedToSelected = false;
          if (wb.focusedNodeKey && wb.focusedNodeId) {
            const focusBox = findNodeHitBox(
              wb.renderedNodeHitBoxes, wb.focusedNodeId.replace(/^#/, ""), selectionBranchId(wb.focusedNodeKey),
            );
            if (focusBox) {
              const focusWz = focusBox.nodeWz ?? 0;
              const proj = wb.activeSandboxCameraRig.projectPoint(
                focusBox.nodeWx,
                focusBox.nodeWy,
                focusWz,
              );
              const sx = proj.x * wb.zoom + wb.panX;
              const sy = proj.y * wb.zoom + wb.panY;
              if (
                sx >= leftInset + 40 &&
                sx <= rect.width - 40 &&
                sy >= 40 &&
                sy <= rect.height - 40
              ) {
                wb.orbitPivotLock = {
                  wx: focusBox.nodeWx,
                  wy: focusBox.nodeWy,
                  wz: focusWz,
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
            const pivotPt = wb.activeSandboxCameraRig.unprojectOrbitPivot(
              centerCanvasX,
              centerCanvasY,
              wb.activeSandboxLookAtZ,
            );
            const pivotProj = wb.activeSandboxCameraRig.projectPoint(
              pivotPt.wx,
              pivotPt.wy,
              pivotPt.wz,
            );
            wb.orbitPivotLock = {
              wx: pivotPt.wx,
              wy: pivotPt.wy,
              wz: pivotPt.wz,
              anchorScreenX: pivotProj.x * wb.zoom + wb.panX,
              anchorScreenY: pivotProj.y * wb.zoom + wb.panY,
            };
          }
        }
      }

      const dx = e.clientX - pointer.dragStartX;
      const dy = e.clientY - pointer.dragStartY;
      pointer.dragStartX = e.clientX;
      pointer.dragStartY = e.clientY;

      // Direct Turntable Manipulation (Three.js OrbitControls / Blender / Sketchfab convention):
      // - Horizontal (`-dx`): front/near side of the 3D turntable moves WITH the cursor (right drag -> front moves right).
      // - Vertical (`+dy` in elevation radians): uniform angular tilt speed across the elevation range.
      wb.targetCameraYaw -= dx * 0.0055;
      const volActive = isVolumetric3DSceneActive();
      const minPitchSin = volActive ? -0.42 : 0.38;
      const maxPitchSin = volActive ? 0.96 : 0.95;
      const minElev = Math.asin(minPitchSin);
      const maxElev = Math.asin(maxPitchSin);
      const curElev = Math.asin(Math.max(minPitchSin, Math.min(maxPitchSin, wb.targetCameraPitch)));
      const nextElev = Math.max(minElev, Math.min(maxElev, curElev + dy * 0.0046));
      wb.targetCameraPitch = Math.sin(nextElev);
      wb.cameraMotionEnergy = Math.min(1.0, wb.cameraMotionEnergy + Math.hypot(dx, dy) * 0.032);
      return;
    }

    if (pointer.isDragging) {
      if (pointer.dragMoved) {
        suppressHoverPeekForGesture(0);
      }
      wb.hoveredCardTooltipKey = null;
      hideCanvasHoverTooltip(canvas);
      syncCanvasCursor();
      const totalDist = Math.hypot(
        e.clientX - pointer.orbitDownClientX,
        e.clientY - pointer.orbitDownClientY,
      );
      const deadzone = e.shiftKey || e.buttons === 2 ? 5 : 3;
      if (!pointer.dragMoved && totalDist <= deadzone) {
        return;
      }
      if (!pointer.dragMoved) {
        pointer.dragMoved = true;
        const deadzoneRatio = deadzone / Math.max(deadzone, totalDist);
        pointer.dragStartX =
          pointer.orbitDownClientX + (e.clientX - pointer.orbitDownClientX) * deadzoneRatio;
        pointer.dragStartY =
          pointer.orbitDownClientY + (e.clientY - pointer.orbitDownClientY) * deadzoneRatio;
        wb.orbitPivotLock = null;
        wb.isCameraResettingOrbit = false;
        wb.targetCameraYaw = wb.cameraYaw;
        wb.targetCameraPitch = wb.cameraPitch;
      }
      const dx = e.clientX - pointer.dragStartX;
      const dy = e.clientY - pointer.dragStartY;
      wb.panX += dx;
      wb.panY += dy;
      wb.targetPanX = wb.panX;
      wb.targetPanY = wb.panY;
      wb.panVelX = 0;
      wb.panVelY = 0;
      wb.cameraMotionEnergy = Math.min(1.0, wb.cameraMotionEnergy + Math.hypot(dx, dy) * 0.025);
      pointer.dragStartX = e.clientX;
      pointer.dragStartY = e.clientY;
      return;
    }

    // Convert screen cursor (mx, my) into world-space (wx, wy) for exact hit-testing
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const worldMouseX = (mx - wb.panX) / wb.zoom;
    const worldMouseY = (my - wb.panY) / wb.zoom;

    const hitChip = hitTestSourceChip(worldMouseX, worldMouseY);
    wb.hoveredSourceChipKey = hitChip ? hitChip.key : null;

    const hitWhatIf = hitChip ? null : hitTestWhatIfChip(worldMouseX, worldMouseY);
    wb.hoveredWhatIfChipKey = hitWhatIf ? hitWhatIf.key : null;

    const hitPlugin = hitChip || hitWhatIf ? null : hitTestPluginChip(worldMouseX, worldMouseY);
    wb.hoveredPluginChipKey = hitPlugin ? hitPlugin.key : null;

    const hitRelation =
      hitChip || hitWhatIf || hitPlugin ? null : hitTestCardRelation(worldMouseX, worldMouseY);
    wb.hoveredCardRelationKey = hitRelation ? hitRelation.key : null;

    const hitEntityChip =
      hitChip || hitWhatIf || hitPlugin || hitRelation
        ? null
        : hitTestCardEntityChip(worldMouseX, worldMouseY);
    wb.hoveredCardEntityChipKey = hitEntityChip ? hitEntityChip.key : null;

    if (!pointer.isPointerOnCanvas) {
      const prevHoverNodeId = wb.hoveredNodeId;
      wb.hoveredNodeId = null;
      if (prevHoverNodeId !== null && wb.pluginHost) {
        wb.pluginHost.emitNodeHover(null);
      }
      notifyCanvasNodePointerLeave();
      syncCanvasHoverTooltip(canvas, pointer, rect);
      syncCanvasCursor();
      return;
    }

    const action = hitChip ?? hitWhatIf ?? hitPlugin ?? hitRelation ?? hitEntityChip;
    let foundHover = action?.node_id ?? null;
    const owner = action && findNodeHitBox(wb.renderedNodeHitBoxes, action.node_id, action.owner_branch_id);
    let foundHitBox = owner?.isSelectable ? owner : null;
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
          foundHitBox = b;
          break;
        }
      }
    }
    const prevHoverNodeId = wb.hoveredNodeId;
    const hoverBranch = foundHitBox?.branch_id ?? action?.owner_branch_id;
    wb.hoveredNodeId = foundHover ? nodeSelectionKey(foundHover, hoverBranch) : null;
    if (foundHover && foundHitBox) {
      const paneEl = typeof document !== "undefined" ? document.getElementById("ks-graph-pane") : null;
      const paneRect = paneEl?.getBoundingClientRect();
      const offsetX = paneRect ? rect.left - paneRect.left : 0;
      const offsetY = paneRect ? rect.top - paneRect.top : 38;
      const left = offsetX + foundHitBox.wx * wb.zoom + wb.panX;
      const top = offsetY + foundHitBox.wy * wb.zoom + wb.panY;
      const right = offsetX + (foundHitBox.wx + foundHitBox.ww) * wb.zoom + wb.panX;
      const bottom = offsetY + (foundHitBox.wy + foundHitBox.wh) * wb.zoom + wb.panY;
      const anchorBox: CanvasNodeAnchorBox = {
        left,
        top,
        right,
        bottom,
        cx: (left + right) * 0.5,
        cy: (top + bottom) * 0.5,
      };
      notifyCanvasNodePointerHover(foundHover, foundHitBox.branch_id || "main", anchorBox, {
        speedPxPerMs,
      });
    } else {
      notifyCanvasNodePointerLeave();
    }
    if (prevHoverNodeId !== wb.hoveredNodeId && wb.pluginHost) {
      const hovNode = foundHover ? findSnapNode(foundHover, hoverBranch) ?? null : null;
      wb.pluginHost.emitNodeHover(hovNode);
    }

    const hitEdgeBundle = foundHover ? null : hitTestEdgeBundleBadge(worldMouseX, worldMouseY);
    wb.hoveredEdgeBundleKey = hitEdgeBundle ? hitEdgeBundle.key : null;

    // Track hovered swimlane header and document territory so their background & header highlight smoothly on focus
    const hitSwimlaneHdr =
      foundHover || hitEdgeBundle ? null : hitTestSwimlaneHeader(worldMouseX, worldMouseY);
    wb.hoveredSwimlaneHeaderKey = hitSwimlaneHdr ? hitSwimlaneHdr.key : null;

    let foundTerritory: string | null = null;
    let foundTerritoryHeader: string | null = null;
    const hitHeaderTb =
      foundHover || hitEdgeBundle || hitSwimlaneHdr
        ? null
        : hitTestTerritoryHeader(worldMouseX, worldMouseY);
    if (hitEdgeBundle) {
      foundTerritory = null;
    } else if (hitSwimlaneHdr) {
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
    syncCanvasHoverTooltip(canvas, pointer, rect);
    syncCanvasCursor();
  });
}
