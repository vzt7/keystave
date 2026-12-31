// Canvas click: chips, swimlane / territory headers, node selection and background clicks.
import { territoryDocumentId } from "../../layout/territoryIdentity.ts";
import { renderAgentContextBar } from "../../agent/agentRender.ts";
import { showToast } from "../../core/dom.ts";
import { t } from "../../core/i18n.ts";
import { callIpc } from "../../core/ipc.ts";
import { wb } from "../../core/state.ts";
import { applyBottomDockOpenState, setActiveBottomDockTab } from "../../dock/bottomDock.ts";
import { renderWhatIfBottomDock } from "../../dock/whatIfDock.ts";
import { openCreateWhatIfModal, openWhatIfStepModal } from "../../dock/whatIfModals.ts";
import { formatWhatIfFriendlyName, getResolvedWhatIfDetails } from "../../dock/whatIfModel.ts";
import { expandRightDrawer } from "../../drawer/rightDrawer.ts";
import { openSourceCitation, renderSourceAndProvenanceBar } from "../../editor/sourceCitations.ts";
import { setOptimisticHighlightedEntity, sidebarStore } from "../../sidebar/sidebarStore.ts";
import {
  centerCameraOnNode,
  focusNodeSetOnCanvas,
  focusWhatIfScenarioOnCanvas,
} from "../cameraFocus.ts";
import { pushJumpReturnPoint, selectNodeOnCanvas } from "../canvasNavigation.ts";
import { nodeSelectionKey, selectionNodeId } from "../nodeIdentity.ts";
import { formatEdgeBundleFocusToast } from "../edgeBundleBadges.ts";
import { getCachedCanvasBoundingRect } from "../sceneBounds.ts";
import {
  applyCanvasNodeSelection,
  getCurrentCanvasSelectionState,
  resolveCanvasEmptyClickClearPlan,
  setSingleCanvasNodeSelection,
  syncCanvasSelectionState,
} from "../selection.ts";
import {
  hitTestCardEntityChip,
  hitTestCardRelation,
  hitTestEdgeBundleBadge,
  hitTestPluginChip,
  hitTestSourceChip,
  hitTestSwimlaneHeader,
  hitTestTerritoryHeader,
  hitTestWhatIfChip,
  resolveBundleDocumentTitle,
} from "./canvasHitTests.ts";
import type { CanvasPointerState } from "./pointerState.ts";

/** Click opens chips and headers, selects nodes (shift adds), or clears selection on the background. */
export function wireCanvasClick(canvas: HTMLCanvasElement, pointer: CanvasPointerState) {
  canvas.addEventListener("click", (e) => {
    if (pointer.dragMoved) return;
    const rect = getCachedCanvasBoundingRect(canvas);
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    const worldMouseX = (mx - wb.panX) / wb.zoom;
    const worldMouseY = (my - wb.panY) / wb.zoom;

    // 1. Clicking a linked `@source` pill inside an expanded node card opens the source doc in the right drawer
    const hitChip = hitTestSourceChip(worldMouseX, worldMouseY);
    if (hitChip) {
      e.stopPropagation();
      pushJumpReturnPoint();
      void openSourceCitation(hitChip.raw_source, hitChip.node_id, hitChip.owner_branch_id);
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
      } else {
        setActiveBottomDockTab("what-if");
        applyBottomDockOpenState("click_inside");
        const cleanPivot = hitWhatIf.node_id.replace(/^#/, "");
        const attachedBranches = getResolvedWhatIfDetails().filter(
          (d) => d.pivot_node_id.replace(/^#/, "") === cleanPivot,
        );
        const currentBranch = wb.SNAP?.active_branch_id ?? "main";
        let nextBranch: string;
        if (attachedBranches.length > 1) {
          const currentIdx = !wb.showAllWhatIfBranches
            ? attachedBranches.findIndex((b) => b.branch_id === currentBranch)
            : -1;
          nextBranch =
            currentIdx >= 0
              ? (attachedBranches[currentIdx + 1]?.branch_id ?? "main")
              : attachedBranches[0].branch_id;
        } else {
          nextBranch =
            !wb.showAllWhatIfBranches && currentBranch === hitWhatIf.branch_id
              ? "main"
              : hitWhatIf.branch_id;
        }
        const nextDetail =
          attachedBranches.find((d) => d.branch_id === nextBranch) ??
          getResolvedWhatIfDetails().find((d) => d.branch_id === nextBranch);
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
            : `${t("whatif.branchSummaryPrefix")}${formatWhatIfFriendlyName(nextBranch, nextDetail?.title)}`,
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

    // 1.7 Clicking a causal row on an inspect-tier detail card selects and centers the linked node
    const hitRelation = hitTestCardRelation(worldMouseX, worldMouseY);
    if (hitRelation) {
      e.stopPropagation();
      wb.hoveredCardRelationKey = null;
      pushJumpReturnPoint();
      void selectNodeOnCanvas(hitRelation.peer_case_id, hitRelation.peer_line_number, hitRelation.peer_id, false, false, false, hitRelation.peer_branch_id);
      centerCameraOnNode(hitRelation.peer_id, { branchId: hitRelation.peer_branch_id });
      wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.85);
      renderAgentContextBar();
      return;
    }

    // 1.8 Clicking an `@entity` chip on an inspect-tier detail card toggles entity spotlight in place
    // without moving the camera away from the open card under the pointer.
    const hitEntityChip = hitTestCardEntityChip(worldMouseX, worldMouseY);
    if (hitEntityChip) {
      e.stopPropagation();
      wb.hoveredCardEntityChipKey = null;
      wb.hoveredEntityName = null;
      const cleanEntity = hitEntityChip.entity_name.replace(/^@+/, "").trim();
      if (cleanEntity) {
        const optimistic = sidebarStore.getState().optimisticHighlightedEntity;
        const currentHighlighted =
          optimistic !== undefined ? optimistic : (wb.SNAP?.highlighted_entity ?? null);
        const next = currentHighlighted === cleanEntity ? null : cleanEntity;
        setOptimisticHighlightedEntity(next);
        void callIpc("highlight_entity_thread", { entity_name: next });
        showToast(next ? `@${cleanEntity}` : "All Entities", "ENTITY");
        renderAgentContextBar();
      }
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
        const clickedKey = nodeSelectionKey(b.node_id, b.branch_id);
        const nextSel = applyCanvasNodeSelection(
          getCurrentCanvasSelectionState(),
          clickedKey,
          isShiftClick,
        );
        syncCanvasSelectionState(nextSel);
        wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.52);
        if (nextSel.focusedNodeId === clickedKey) {
          void selectNodeOnCanvas(b.case_id, b.line_number, b.node_id, false, isShiftClick, true, b.branch_id);
        } else {
          renderSourceAndProvenanceBar();
        }
        renderAgentContextBar();
        if (wb.rightPanelView === "doc") {
          const count = nextSel.selectedNodeIds.length;
          showToast(
            count > 1
              ? `${count} NODES: #${nextSel.selectedNodeIds.map(selectionNodeId).join(", #")}`
              : isShiftClick
                ? `#${b.node_id} (L${b.line_number}, PINNED)`
                : `#${b.node_id} (L${b.line_number})`,
            count > 1 ? "MULTI" : "NODE",
            { id: "canvas-node-selection" },
          );
        }
        return;
      }
    }

    // 1.9 Clicking a cross-document edge bundle count badge selects & focuses all endpoint nodes
    const hitEdgeBundle = hitTestEdgeBundleBadge(worldMouseX, worldMouseY);
    if (hitEdgeBundle) {
      e.stopPropagation();
      wb.hoveredEdgeBundleKey = null;
      if (hitEdgeBundle.endpointNodeIds.length > 0) {
        pushJumpReturnPoint();
        syncCanvasSelectionState({
          selectedNodeIds: hitEdgeBundle.endpointNodeIds,
          pinnedDetailNodeIds: [],
          focusedNodeId: hitEdgeBundle.endpointNodeIds[0] ?? null,
        });
        focusNodeSetOnCanvas(hitEdgeBundle.endpointNodeIds);
        wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.72);
        renderAgentContextBar();
        renderSourceAndProvenanceBar();
        showToast(
          formatEdgeBundleFocusToast({
            docA: resolveBundleDocumentTitle(hitEdgeBundle.caseA),
            docB: resolveBundleDocumentTitle(hitEdgeBundle.caseB),
            edgeCount: hitEdgeBundle.count,
            nodeCount: hitEdgeBundle.endpointNodeIds.length,
            lang: wb.currentLang,
          }),
          "BUNDLE",
        );
      }
      return;
    }

    const clickedSwimlaneHeader = hitTestSwimlaneHeader(worldMouseX, worldMouseY);
    if (clickedSwimlaneHeader) {
      e.stopPropagation();
      setActiveBottomDockTab("what-if");
      applyBottomDockOpenState("click_inside");
      const targetDetail = getResolvedWhatIfDetails().find(
        (d) => d.branch_id === clickedSwimlaneHeader.branch_id,
      );
      const swimlanePivot = targetDetail?.pivot_node_id;
      const alreadyActive =
        !wb.showAllWhatIfBranches &&
        wb.SNAP?.active_branch_id === clickedSwimlaneHeader.branch_id;
      if (alreadyActive) {
        focusWhatIfScenarioOnCanvas({
          kind: "branch",
          branchId: clickedSwimlaneHeader.branch_id,
          pivotNodeId: swimlanePivot,
        });
      } else {
        wb.showAllWhatIfBranches = false;
        void callIpc("set_active_branch", {
          branch_id: clickedSwimlaneHeader.branch_id,
          compare_with_main: true,
        }).then(() => {
          renderWhatIfBottomDock(true);
          focusWhatIfScenarioOnCanvas({
            kind: "branch",
            branchId: clickedSwimlaneHeader.branch_id,
            pivotNodeId: swimlanePivot,
          });
        });
        showToast(
          `${t("whatif.branchSummaryPrefix")}${formatWhatIfFriendlyName(
            clickedSwimlaneHeader.branch_id,
            targetDetail?.title,
          )}`,
          "WHAT-IF",
        );
      }
      return;
    }

    const clickedTerritoryHeader = hitTestTerritoryHeader(worldMouseX, worldMouseY);
    if (clickedTerritoryHeader) {
      wb.pluginHost?.emitTerritoryClick({
        caseId: territoryDocumentId(clickedTerritoryHeader.case_id),
        relPath: clickedTerritoryHeader.rel_path,
      });
      // Do not center or pan the camera on territory title click so zoomed viewports never lose context
      void callIpc("open_markdown_file", { rel_path: clickedTerritoryHeader.rel_path });
      expandRightDrawer();
      showToast(clickedTerritoryHeader.title, "DOCUMENT");
      return;
    }

    // Clicking empty canvas space uses layered dismissal (mirroring Esc):
    // 1. If nodes are selected/pinned/focused, clear node selection first without collapsing the right drawer.
    // 2. Otherwise, if a locked entity spotlight is active, clear `highlighted_entity` on a single background click.
    const optimisticEntity = sidebarStore.getState().optimisticHighlightedEntity;
    const activeHighlightedEntity =
      optimisticEntity !== undefined ? optimisticEntity : (wb.SNAP?.highlighted_entity ?? null);
    const hasNodeSelection =
      wb.selectedNodeIds.size > 0 || wb.pinnedDetailNodeIds.size > 0 || wb.focusedNodeId !== null;
    const clearPlan = resolveCanvasEmptyClickClearPlan({
      hasNodeSelection,
      hasHighlightedEntity: Boolean(activeHighlightedEntity),
    });
    if (clearPlan.clearNodeSelection) {
      setSingleCanvasNodeSelection(null);
      renderAgentContextBar();
      renderSourceAndProvenanceBar();
    } else if (clearPlan.clearEntityFilter) {
      wb.hoveredEntityName = null;
      setOptimisticHighlightedEntity(null);
      void callIpc("highlight_entity_thread", { entity_name: null });
      renderAgentContextBar();
    }
  });
}
