// Creates the bundled plugin host and bridges it to the workbench.
import { selectedDocumentIds, selectionNodeId } from "./canvas/nodeIdentity.ts";
import { refreshDynamicTokensEffect, setDynamicEditorTokenRules } from "../codemirrorKeystavePlugin.ts";
import { reassembleMarkdownFrontmatterAndBody, splitMarkdownFrontmatterAndBody } from "../frontmatterParser.ts";
import {
  CORE_STATIC_TABS,
  createBoardViewExtensionPlugin,
  createRiskRadarExtensionPlugin,
  createSemanticRecallExtensionPlugin,
  KeystavePluginHost,
  type PluginHostEnvironment,
  type PluginPersistenceBackend,
  type RecallSeedCandidate,
  resolveLocalizedText,
} from "../pluginSystem.ts";
import { prefillAgentComposer } from "./agent/agentComposer.ts";
import { isAgentByokExplicitlyDisabled } from "./agent/agentContext.ts";
import { piAgentRuntime } from "./agent/agentRuntime.ts";
import type { RightPanelView } from "./agent/agentTypes.ts";
import { revealOnCanvas } from "./canvasView/reveal.ts";
import { handleCanvasViewUnregistered, syncCanvasViewsWithHost } from "./canvasView/viewHost.ts";
import { statusAccentColor } from "./canvas/drawPrimitives.ts";
import { wakeCanvasFrameLoop } from "./canvas/idleThrottle.ts";
import { widenCanvasScopeToProject } from "./canvas/scopeSync.ts";
import { canvasKeyForDocumentId, findSelectedCanvasNode, syncCanvasSelectionState } from "./canvas/selection.ts";
import { registerCanvasStyleModule } from "./canvas/theme/styleRegistry.ts";
import { DEFAULT_CANVAS_THEME_ID } from "./canvas/theme/themeRegistry.ts";
import { evaluateCurrentCanvasDocScope, nodeDocumentPath } from "./core/canvasScope.ts";
import { cleanNodeIdOf, showToast } from "./core/dom.ts";
import { hooks } from "./core/hooks.ts";
import { previewSnapshot } from "./core/ipcSnapshots.ts";
import { t } from "./core/i18n.ts";
import {
  callIpcResult,
  navigateDocument,
  isNativeTauriWindow,
  loadPluginHostState,
  mergeSemanticSourceIndexConsent,
  savePluginHostState,
} from "./core/ipc.ts";
import {
  closePluginModalsByPlugin,
  openPluginModal,
} from "./core/pluginModalStore.ts";
import { editorInputBlocked } from "./editor/documentSession.ts";
import { wb } from "./core/state.ts";
import { isBuiltinLayoutAlgo, type LayoutAlgorithmId, type RuntimeSnapshot, type SidebarTabId } from "./core/types.ts";
import {
  applyBottomDockOpenState,
  isBottomDockHeldOpen,
  setActiveBottomDockTab,
  setBottomDockPluginHeld,
} from "./dock/bottomDock.ts";
import { clearBottomDockHoverCloseTimer } from "./dock/bottomDockControls.ts";
import { syncBottomDockTabSlider } from "./dock/dockTabSlider.ts";
import {
  expandRightDrawer,
  setRightPanelView,
  syncDrawerViewSegSlider,
  syncStageToggleButtons,
} from "./drawer/rightDrawer.ts";
import { jumpToEditorLine, saveMarkdownNow } from "./editor/editorCore.ts";
import { renderSettingsPluginsManager } from "./settings/pluginManager.ts";
import { setActiveSidebarTab, setSidebarPinnedState } from "./sidebar/leftSidebar.ts";
import { refreshAllCustomSelects } from "./toolbar/customSelect.ts";
import { syncUnifiedToolbarDropdownUi } from "./toolbar/toolbarUi.ts";
import { applyViewPreset, setSpatialLayoutAlgorithm } from "./toolbar/viewControls.ts";

export function getKeystavePluginHost(): KeystavePluginHost | null {
  return wb.pluginHost;
}

function serializePluginToolOutput(output: unknown): string {
  if (typeof output === "string") return output;
  if (output === null || output === undefined) return "";
  try {
    return JSON.stringify(output, null, 2);
  } catch {
    return String(output);
  }
}

export function isActiveDocumentPluginWritable(): boolean {
  const path = wb.SNAP?.active_file_path;
  return Boolean(path && !editorInputBlocked() && !wb.SNAP?.read_only_newer_format && path.startsWith("sources/"));
}

export function syncPluginAgentToolsToPiRuntime() {
  if (!wb.pluginHost) return;
  const lang = wb.currentLang === "en" ? "en" : "zh";
  const specs = Array.from(wb.pluginHost.slots.map("agent.tool").values()).map(({ ext }) => ({
    name: ext.name,
    description: resolveLocalizedText(ext.description, lang),
    parameters: ext.parameters,
    risk: ext.risk,
    execute: async (params: Record<string, unknown>) => {
      const res = await wb.pluginHost!.executeAgentTool(ext.name, params);
      if (res.error) {
        throw new Error(res.error);
      }
      if (!res.executed) {
        throw new Error(`Plugin tool '${ext.name}' is unavailable.`);
      }
      return serializePluginToolOutput(res.output);
    },
  }));
  piAgentRuntime.setDynamicPluginTools(specs);
}

function setActiveFileContent(content: string): void {
  previewSnapshot({ active_file_content: content });
}

export function createTauriPluginPersistenceBackend(): PluginPersistenceBackend | undefined {
  if (!isNativeTauriWindow()) return undefined;
  const notifyFailure = () => {
    if (typeof document !== "undefined") showToast(t("plugins.persistenceUnavailable"), "PLUGIN");
  };
  const onSaveFailure = (error: unknown): never => {
    notifyFailure();
    throw error;
  };
  return {
    load: async (projectId) => {
      const bundle = await loadPluginHostState(projectId);
      if (bundle.globalUnavailable || bundle.projectUnavailable) notifyFailure();
      return bundle;
    },
    saveGlobal: (state) => savePluginHostState("global", state).catch(onSaveFailure),
    mergeSemanticSourceIndexConsent,
    saveProject: (projectId, state, projectRoot) =>
      savePluginHostState("project", state, projectId, projectRoot).catch(onSaveFailure),
  };
}

export function initKeystavePluginSystem(): KeystavePluginHost {
  if (wb.pluginHost) return wb.pluginHost;

  const persistenceBackend = createTauriPluginPersistenceBackend();
  const env: PluginHostEnvironment = {
    getSnapshot: () => wb.SNAP ?? ({} as RuntimeSnapshot),
    persistenceBackend,
    getLiveActiveFileContent: () => {
      if (wb.editorView) {
        return reassembleMarkdownFrontmatterAndBody(
          wb.currentRawFrontmatterBlock,
          wb.editorView.state.doc.toString(),
        );
      }
      return wb.SNAP?.active_file_content ?? "";
    },
    getLang: () => (wb.currentLang === "en" ? "en" : "zh"),
    getSelectedNodeIds: () => selectedDocumentIds(wb.selectedNodeIds),
    getHoveredNodeId: () => wb.hoveredNodeId ? selectionNodeId(wb.hoveredNodeId) : null,
    getViewportState: () => ({
      mode: wb.activeViewMode === "3d" ? "3d" : "2d",
      zoom: wb.zoom,
      panX: wb.panX,
      panY: wb.panY,
      layoutAlgo: wb.activeLayoutAlgo,
      themeId: wb.SNAP?.active_theme_id ?? DEFAULT_CANVAS_THEME_ID,
    }),
    focusNode: (nodeId, options) => {
      const cleanId = cleanNodeIdOf(nodeId);
      if (wb.activeStageMode === "preview") {
        expandRightDrawer({ exitPreviewToCanvas: true });
      }
      const key = canvasKeyForDocumentId(cleanId);
      if (options?.select !== false) {
        syncCanvasSelectionState({
          selectedNodeIds: [key],
          pinnedDetailNodeIds: options?.pinDetailCard ? [key] : [],
          focusedNodeId: key,
        });
      }
      if (options?.openDoc) {
        const node = findSelectedCanvasNode(key);
        const path = node ? nodeDocumentPath(node) : "";
        void navigateDocument(path, "reload", () => expandRightDrawer({ view: "doc" }));
      }
      revealOnCanvas({ kind: "node", nodeId: cleanId }, { motionEnergy: 0.85 });
    },
    focusTerritory: (caseId) => {
      if (wb.activeStageMode === "preview") {
        expandRightDrawer({ exitPreviewToCanvas: true });
      }
      revealOnCanvas({ kind: "territory", caseId }, { motionEnergy: 0.85 });
    },
    selectNodes: (nodeIds, options) => {
      const keys = nodeIds.map(canvasKeyForDocumentId);
      syncCanvasSelectionState({
        selectedNodeIds: keys,
        pinnedDetailNodeIds: options?.pinDetailCard && keys.length === 1 ? keys : [],
        focusedNodeId: keys[0] ?? null,
      });
    },
    pulseNodes: (nodeIds, colorHex) => {
      const activeBranch = wb.SNAP?.active_branch_id || "main";
      for (const nid of nodeIds) {
        const clean = cleanNodeIdOf(nid);
        let matched = false;
        const prefix = `${clean}::`;
        for (const [k, cur] of wb.nodeTemporalStateMap.entries()) {
          if (k === clean || k.startsWith(prefix)) {
            cur.pulse = 1.0;
            if (colorHex) cur.accentHex = colorHex;
            matched = true;
          }
        }
        if (!matched) {
          const node = wb.SNAP?.scene?.nodes.find((n) => cleanNodeIdOf(n.node_id) === clean);
          const branchId = node?.branch_id || activeBranch;
          wb.nodeTemporalStateMap.set(`${clean}::${branchId}`, {
            presence: 1.0,
            pulse: 1.0,
            accentHex: colorHex ?? statusAccentColor(node?.status ?? "active", branchId),
          });
        }
      }
      wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.65);
    },
    setSpotlight: (nodeIds) => {
      const cleanSet = nodeIds ? new Set(Array.from(nodeIds).map(cleanNodeIdOf)) : null;
      wb.pluginSpotlightSet = cleanSet;
      if (cleanSet && cleanSet.size > 0 && wb.canvasScope === "file" && wb.SNAP?.scene?.nodes) {
        const hasCrossDocHit = wb.SNAP.scene.nodes.some(
          (n) =>
            cleanSet.has(cleanNodeIdOf(n.node_id)) &&
            !evaluateCurrentCanvasDocScope(n.case_id, undefined, wb.SNAP!, "file").isSelectable,
        );
        if (hasCrossDocHit) {
          widenCanvasScopeToProject({ notifyView: false });
        }
      }
      wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.5);
      hooks.syncCanvasViewState();
    },
    getSpotlight: () => wb.pluginSpotlightSet,
    setViewportDimension: (dim) => {
      if (dim === "2d") {
        applyViewPreset("2d_workflow", true);
      } else {
        applyViewPreset("3d_iso", true);
      }
    },
    registerCanvasStyle: (module) => registerCanvasStyleModule(module),
    setLayoutAlgorithm: (algoId) => {
      setSpatialLayoutAlgorithm(algoId as LayoutAlgorithmId, true);
    },
    openFile: (relPath, options) => navigateDocument(relPath, "reload", () => {
      if (options?.expandDrawer !== false) {
        setRightPanelView("doc");
        expandRightDrawer({ view: "doc" });
      }
      if (typeof options?.line === "number" && Number.isFinite(options.line)) {
        jumpToEditorLine(options.line, undefined, options?.expandDrawer !== false);
      }
    }),
    scrollToNode: (nodeId) => {
      const cleanId = cleanNodeIdOf(nodeId);
      const key = canvasKeyForDocumentId(cleanId);
      const node = findSelectedCanvasNode(key);
      const path = node ? nodeDocumentPath(node) : "";
      void navigateDocument(path, "ensure", () => {
        const current = findSelectedCanvasNode(key);
        if (!current || nodeDocumentPath(current) !== path) return;
        expandRightDrawer({ view: "doc", exitPreviewToCanvas: wb.activeStageMode === "preview" });
        jumpToEditorLine(current.line_number, cleanId, true);
      });
      revealOnCanvas({ kind: "node", nodeId: cleanId }, { motionEnergy: 0.7 });
    },
    replaceActiveFileBody: (newBodyOrFullMarkdown) => {
      if (!isActiveDocumentPluginWritable() || !wb.SNAP || !wb.SNAP.active_file_path) return false;
      const parsedNew = splitMarkdownFrontmatterAndBody(newBodyOrFullMarkdown);
      let rawFm = wb.currentRawFrontmatterBlock;
      if (parsedNew.rawFrontmatterBlock) {
        rawFm = parsedNew.rawFrontmatterBlock;
        wb.currentRawFrontmatterBlock = rawFm;
      } else if (!rawFm && wb.SNAP.active_file_content) {
        rawFm = splitMarkdownFrontmatterAndBody(wb.SNAP.active_file_content).rawFrontmatterBlock;
        wb.currentRawFrontmatterBlock = rawFm;
      }
      const bodyToApply = parsedNew.rawFrontmatterBlock
        ? parsedNew.bodyMarkdown
        : newBodyOrFullMarkdown;
      const fullMd = reassembleMarkdownFrontmatterAndBody(rawFm, bodyToApply);
      if (wb.editorView) {
        wb.editorView.dispatch({
          changes: { from: 0, to: wb.editorView.state.doc.length, insert: bodyToApply },
        });
      } else {
        void saveMarkdownNow(wb.SNAP.active_file_path, fullMd);
      }
      setActiveFileContent(fullMd);
      return true;
    },
    insertTextAtCursor: (text) => {
      if (!text || !isActiveDocumentPluginWritable() || !wb.SNAP || !wb.SNAP.active_file_path) {
        return false;
      }
      if (wb.editorView) {
        const { from, to } = wb.editorView.state.selection.main;
        wb.editorView.dispatch({
          changes: { from, to, insert: text },
          selection: { anchor: from + text.length },
        });
        setActiveFileContent(
          reassembleMarkdownFrontmatterAndBody(wb.currentRawFrontmatterBlock, wb.editorView.state.doc.toString()),
        );
        return true;
      }
      const existing = wb.SNAP.active_file_content ?? "";
      const sep = existing && !existing.endsWith("\n") && !text.startsWith("\n") ? "\n" : "";
      const nextFull = `${existing}${sep}${text}`;
      void saveMarkdownNow(wb.SNAP.active_file_path, nextFull);
      setActiveFileContent(nextFull);
      return true;
    },
    openAgentWithPrompt: (prompt) => {
      expandRightDrawer({ view: "agent" });
      if (isAgentByokExplicitlyDisabled()) {
        showToast(t("agent.requiresByokToast"), "AGENT");
        return;
      }
      prefillAgentComposer(prompt);
    },
    openModal: (options) => {
      if (typeof document === "undefined") return false;
      const rootEl = document.getElementById("ks-react-root");
      if (rootEl?.dataset.hudMounted !== "true") return false;
      hooks.closeHostPopups();
      openPluginModal(options);
      return true;
    },
    closePluginModals: (pluginId) => {
      closePluginModalsByPlugin(pluginId);
    },
    showToast: (message, badge) => {
      showToast(message, badge ?? "PLUGIN");
    },
    activateSidebarTab: (tabId) => {
      setActiveSidebarTab(tabId as SidebarTabId, true);
      setSidebarPinnedState(true);
    },
    activateBottomDockTab: (tabId, expandLayer2) => {
      setActiveBottomDockTab(tabId);
      if (expandLayer2) {
        clearBottomDockHoverCloseTimer();
        applyBottomDockOpenState("click_inside");
      }
    },
    getBottomDockState: () => ({
      isOpen: wb.bottomDockOpenState.isOpen,
      pinned: wb.bottomDockOpenState.pinnedByClick,
      heldOpen: isBottomDockHeldOpen(),
      activeTabId: wb.activeBottomDockTab,
    }),
    setBottomDockOpen: (open, options) => {
      if (options?.tabId) {
        setActiveBottomDockTab(options.tabId);
      }
      clearBottomDockHoverCloseTimer();
      if (open) {
        applyBottomDockOpenState((options?.pin ?? true) ? "click_inside" : "open");
      } else {
        wb.suppressBottomDockHoverUntilLeave = true;
        applyBottomDockOpenState("dismiss");
      }
    },
    setBottomDockPluginHold: (held, options) => {
      setBottomDockPluginHeld(held, Boolean(options?.lockOutsideClick));
      if (held) {
        clearBottomDockHoverCloseTimer();
      } else if (options?.closeIfUnheld && !wb.bottomDockOpenState.pinnedByClick) {
        applyBottomDockOpenState("click_outside");
      }
    },
    activateRightDrawerTab: (tabId, expandMode) => {
      setRightPanelView(tabId as RightPanelView);
      expandRightDrawer({ view: tabId as RightPanelView, mode: expandMode });
    },
    createSourceFile: async (draft, origin) => {
      if (!wb.SNAP || wb.SNAP.has_active_project === false || wb.SNAP.read_only_newer_format) {
        return false;
      }
      const { error } = await callIpcResult("create_source_file", {
        ...origin,
        source_id: draft.sourceId,
        title: draft.title,
        content: draft.content,
        linked_case_id: draft.linkedCaseId,
        parent_dir: draft.parentDir,
      }, origin);
      return !error;
    },
    onCanvasViewUnregistered: (viewId) => handleCanvasViewUnregistered(viewId),
    onSlotsChanged: () => {
      if (wb.pluginHost) {
        wb.canonicalSpatialLayoutCache.clear();
        if (
          wb.pendingPersistedPluginLayoutAlgo &&
          wb.pluginHost.slots.map("canvas.layout").has(wb.pendingPersistedPluginLayoutAlgo)
        ) {
          wb.activeLayoutAlgo = wb.pendingPersistedPluginLayoutAlgo;
          wb.pendingPersistedPluginLayoutAlgo = null;
          wakeCanvasFrameLoop();
        } else if (
          !isBuiltinLayoutAlgo(wb.activeLayoutAlgo) &&
          !wb.pluginHost.slots.map("canvas.layout").has(wb.activeLayoutAlgo)
        ) {
          setSpatialLayoutAlgorithm("dag_layered", false);
        }
        syncCanvasViewsWithHost();
        wb.pluginHost.syncDynamicDomSlots();
        syncUnifiedToolbarDropdownUi();
        syncPluginAgentToolsToPiRuntime();
        setDynamicEditorTokenRules(wb.pluginHost.getDynamicEditorTokenRules());
        if (wb.editorView) {
          wb.editorView.dispatch({ effects: refreshDynamicTokensEffect.of(Date.now()) });
        }
        if (typeof document !== "undefined") {
          refreshAllCustomSelects();
          syncDrawerViewSegSlider(false);
          syncBottomDockTabSlider(false);
          syncStageToggleButtons();
          renderSettingsPluginsManager();
        }
        wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.5);
      }
    },
  };

  const host = new KeystavePluginHost(env);
  wb.pluginHost = host;

  // Bundled plugins activate synchronously so the first HUD render already sees their slots
  host.registerBuiltinPlugins([
    createRiskRadarExtensionPlugin(),
    createBoardViewExtensionPlugin(),
    createSemanticRecallExtensionPlugin({
      fetchSeeds: async (req) => {
        if (!isNativeTauriWindow()) return [];
        await host.flushPersistence();
        const res = await callIpcResult("semantic_recall_seeds", req);
        if (res.error) {
          throw new Error(res.error);
        }
        const rawSeeds = res.result?.seeds;
        if (!Array.isArray(rawSeeds)) return [];
        return rawSeeds.map((s): RecallSeedCandidate => ({
          nodeId: s.node_id,
          score: s.score,
          ...(typeof s.max_hops === "number" ? { maxHops: s.max_hops } : {}),
        }));
      },
    }),
  ]);
  const activeSidebarTab = wb.activeSidebarTab;
  const isCoreSidebarTab = CORE_STATIC_TABS["sidebar.tab"].some((t) => t.id === activeSidebarTab);
  const isRegisteredSidebarTab = host.slots.map("sidebar.tab").has(activeSidebarTab);
  const isLazySidebarTab = host.getInstalledPlugins().some(
    (rec) =>
      rec.enabled &&
      rec.definition.manifest.activationEvents?.includes(`onSidebarTab:${activeSidebarTab}`),
  );
  if (!isCoreSidebarTab && !isRegisteredSidebarTab && !isLazySidebarTab) {
    setActiveSidebarTab("docs", true);
  }
  syncCanvasViewsWithHost();
  if (persistenceBackend) {
    const initialProjectId =
      wb.SNAP && wb.SNAP.has_active_project !== false ? (wb.SNAP.active_project_id || null) : null;
    void host.hydratePersistenceFromHost(initialProjectId, wb.SNAP?.active_project_root);
  }

  // Hook dynamic editor tokens and Pi Agent tools
  syncPluginAgentToolsToPiRuntime();
  setDynamicEditorTokenRules(host.getDynamicEditorTokenRules());
  if (wb.editorView) {
    wb.editorView.dispatch({ effects: refreshDynamicTokensEffect.of(Date.now()) });
  }

  return host;
}
