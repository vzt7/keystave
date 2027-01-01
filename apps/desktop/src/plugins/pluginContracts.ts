import type {
  CanvasStyleModule,
  CanvasThemeBranchSwatch,
  CanvasThemeTokens,
} from "../canvasStyleTypes.ts";
import { Icons, type IconName } from "../icons.ts";
import {
  renderShadcnBadgeHtml,
  renderShadcnButtonHtml,
  renderShadcnCardHtml,
  renderShadcnInputHtml,
  renderShadcnSwitchHtml,
} from "../shadcnPrimitives.ts";
import type {
  NodeSpatialLayout,
  SceneEdge,
  TimelineKeyframePoint,
  VaultFileEntry,
  WhatIfBranchDetail,
  WhatIfFocusTarget,
  WorkbenchSnapshot,
} from "../types.ts";

// ============================================================================
// 1. Core Plugin-First Contracts & Extension Slot Types
// ============================================================================

export type PluginSlotKind =
  | "sidebar.tab"
  | "sidebar.headerAction"
  | "bottomDock.tab"
  | "rightDrawer.tab"
  | "canvas.decorator"
  | "canvas.cardChip"
  | "canvas.view"
  | "canvas.layout"
  | "canvas.style"
  | "canvas.toolbar"
  | "editor.tokenRule"
  | "editor.headerAction"
  | "agent.tool"
  | "agent.slashCommand"
  | "command"
  | "lint.rule"
  | "source.importer"
  | "vault.exporter"
  | "recall.seedProvider";

/**
 * Plugins are bundled, in-process modules: `builtin` ones cannot be disabled, `official` ones can.
 * There is no remote or third-party loading (see `docs/modules/plugin-kernel.md`).
 */
export type PluginTrustTier = "builtin" | "official";

/**
 * `dormant`: enabled with declarative `activationEvents`, awaiting a matching on-demand trigger.
 * `standby`: enabled (and triggered/eager) but waiting for a dependency to become active.
 * `error`: activation failed. `circuit-broken`: torn down after repeated hook faults.
 */
export type PluginLifecycleState =
  | "disabled"
  | "dormant"
  | "standby"
  | "activating"
  | "active"
  | "error"
  | "circuit-broken";

/** Core HUD tabs that live in `index.html`; plugins cannot reuse these ids, and their `order` interleaves plugin tabs. */
export const CORE_STATIC_TABS: Readonly<
  Record<"sidebar.tab" | "bottomDock.tab" | "rightDrawer.tab", ReadonlyArray<{ id: string; order: number }>>
> = {
  "sidebar.tab": [
    { id: "docs", order: 10 },
    { id: "entities", order: 20 },
    { id: "mutations", order: 30 },
  ],
  "bottomDock.tab": [
    { id: "timeline", order: 10 },
    { id: "what-if", order: 20 },
  ],
  "rightDrawer.tab": [
    { id: "agent", order: 10 },
    { id: "doc", order: 20 },
  ],
};

export interface PluginSettingFieldSpec {
  key: string;
  label: string | { zh: string; en: string };
  type: "boolean" | "number" | "select" | "string";
  default: boolean | number | string;
  min?: number;
  max?: number;
  step?: number;
  placeholder?: string | { zh: string; en: string };
  options?: Array<{ value: string; label: string | { zh: string; en: string } }>;
}

export type PluginActivationEvent =
  | "*"
  | "onStartup"
  | `onCommand:${string}`
  | `onSlashCommand:${string}`
  | `onTool:${string}`
  | `onCanvasView:${string}`
  | `onSidebarTab:${string}`
  | `onBottomDockTab:${string}`
  | `onRightDrawerTab:${string}`
  | "onLint"
  | "onRecall"
  | `onImport:${string}`
  | `onExport:${string}`;

export interface KeystavePluginManifest {
  /** Globally unique plugin ID (e.g. `ext.risk-radar`) */
  id: string;
  /** Display name (supports localized string or `{ zh, en }`) */
  name: string | { zh: string; en: string };
  version: string;
  description: string | { zh: string; en: string };
  author?: string;
  /** `builtin` plugins are always enabled; defaults to `official` */
  trustTier?: PluginTrustTier;
  /** Every slot the plugin registers; registering an undeclared slot fails activation */
  slots: PluginSlotKind[];
  /** Optional declarative activation triggers (`*`/`onStartup` or omitted = eager at boot). */
  activationEvents?: PluginActivationEvent[];
  /** Optional list of required plugin IDs that must be active before this plugin activates */
  dependencies?: string[];
  /** Optional declarative settings schema rendered in `#settings-pane-plugins` and accessed via `ctx.settings` */
  settingsSchema?: PluginSettingFieldSpec[];
  /** Timeout for an async `activate` / `deactivate` in milliseconds (default 5000ms) */
  activationTimeoutMs?: number;
  /** Whether enabled by default on first boot */
  defaultEnabled?: boolean;
}

export interface Disposable {
  dispose(): void;
}

export class DisposableStore implements Disposable {
  private items: Disposable[] = [];
  private isDisposed = false;

  get disposed(): boolean {
    return this.isDisposed;
  }

  add<T extends Disposable>(item: T): T {
    if (this.isDisposed) {
      try {
        item.dispose();
      } catch {
        // Ignore disposal errors on already-disposed store
      }
      return item;
    }
    this.items.push(item);
    return item;
  }

  addFn(fn: () => void): Disposable {
    return this.add({ dispose: fn });
  }

  dispose(): void {
    if (this.isDisposed) return;
    this.isDisposed = true;
    const copy = this.items.splice(0, this.items.length);
    for (let i = copy.length - 1; i >= 0; i--) {
      try {
        copy[i].dispose();
      } catch (err) {
        console.warn("[KeystavePluginHost] Disposable error:", err);
      }
    }
  }
}

// ── 1.1 Left Sidebar Extension Contracts (`#ks-ribbon` + `#ks-sidebar`) ──

export interface SidebarListItemSpec {
  id: string;
  title: string;
  subtitle?: string;
  metaRight?: string;
  badgeText?: string;
  /** Legacy tone for the label and canvas pulse. */
  statusDot?: "active" | "stale" | "falsified" | "info" | "neutral";
  /** Declarative bidirectional canvas linkage */
  canvasLink?: {
    nodeId?: string;
    territoryCaseId?: string;
    relPath?: string;
    entityName?: string;
    highlightNodesOnHover?: string[];
  };
  onClick?: () => void;
}

export interface SidebarListGroupSpec {
  id: string;
  title: string;
  count?: number;
  items: SidebarListItemSpec[];
}

export interface SidebarPanelRenderContext {
  snapshot: WorkbenchSnapshot;
  lang: "zh" | "en";
  filterQuery: string;
  container: HTMLElement;
  /** Helper to render declarative Editorial Obsidian grouped list cards */
  renderGroupedList: (groups: SidebarListGroupSpec[], emptyMessage?: string) => void;
}

export interface SidebarHeaderActionSpec {
  id: string;
  targetTabId: string;
  label: string | { zh: string; en: string };
  icon?: IconName | string;
  title?: string | { zh: string; en: string };
  onClick: () => void;
}

export interface SidebarTabExtension {
  /** Tab ID used in `data-ribbon-tab="<id>"` and `data-tab-panel="<id>"` */
  id: string;
  title: string | { zh: string; en: string };
  icon: IconName | string;
  order?: number;
  /** Optional header action buttons inside `.sidebar-head` */
  headerActions?: Array<{
    id: string;
    label: string | { zh: string; en: string };
    icon?: IconName | string;
    active?: () => boolean;
    onClick: () => void;
  }>;
  /** If true, mounts a search/filter input bar at top of the panel */
  searchable?: boolean;
  searchPlaceholder?: string | { zh: string; en: string };
  /** Called to render or refresh the panel contents */
  render?: (ctx: SidebarPanelRenderContext) => void | (() => void);
  onActivate?: () => void;
  onOpen?: () => void;
}

// ── 1.2 Bottom Dock Extension Contracts (`#aeon-scrubber-dock`) ──

export interface BottomDockSummaryData {
  pillText: string;
  pillTone?: "active" | "warning" | "danger" | "info" | "neutral";
  summaryText: string;
  metrics?: string[];
}

export interface BottomDockTabExtension {
  /** Tab ID used in `data-bottom-dock-tab="<id>"`, `data-bottom-dock-summary-for="<id>"`, `data-bottom-dock-panel="<id>"` */
  id: string;
  title: string | { zh: string; en: string };
  icon: IconName | string;
  order?: number;
  badgeCount?: (snapshot: WorkbenchSnapshot) => number | string | null;
  /** Layer 1 right-side compact status summary */
  resolveSummary?: (snapshot: WorkbenchSnapshot, lang: "zh" | "en") => BottomDockSummaryData | null;
  /** Layer 2 (`66px` height) interactive control bar mount */
  renderPanel?: (
    container: HTMLElement,
    snapshot: WorkbenchSnapshot,
    lang: "zh" | "en",
  ) => void | (() => void);
  onActivate?: () => void;
  onOpen?: () => void;
  onClose?: () => void;
}

export interface BottomDockUiState {
  isOpen: boolean;
  pinned: boolean;
  heldOpen: boolean;
  activeTabId: string;
}

export interface SetBottomDockOpenOptions {
  /** Optional bottom-dock tab to activate before changing open state. */
  tabId?: string;
  /** Pin Layer 2 open against `hover_leave_timeout` when opening (defaults to `true`). */
  pin?: boolean;
}

export interface HoldBottomDockOpenOptions {
  /** Optional bottom-dock tab to activate when acquiring the hold. */
  tabId?: string;
  /** Expand Layer 2 immediately when acquiring the hold (defaults to `true`). */
  open?: boolean;
  /** Pin Layer 2 after hold release unless explicitly closed (defaults to `false`). */
  pin?: boolean;
  /**
   * Also block outside-click dismissal while this hold is active (defaults to `false`, so holds
   * prevent passive `mouseleave` auto-close while letting outside clicks or the header toggle close).
   */
  lockOutsideClick?: boolean;
  /**
   * When `true`, disposing this hold collapses Layer 2 if unpinned and no other plugin or active
   * timeline session holds it open (defaults to `false`).
   */
  closeOnDispose?: boolean;
}

// ── 1.3 Right Drawer Extension Contracts (`#ks-editor-pane`) ──

export interface RightDrawerTabExtension {
  /** View ID used in `data-right-view-btn="<id>"`, `data-for="<id>"`, `data-drawer-view="<id>"` */
  id: string;
  title: string | { zh: string; en: string };
  icon: IconName | string;
  order?: number;
  shortcut?: string;
  /** Optional contextual action bar rendered inside `.drawer-head-actions[data-for="<id>"]` */
  renderHeaderActions?: (
    container: HTMLElement,
    snapshot: WorkbenchSnapshot,
    lang: "zh" | "en",
  ) => void;
  /** Main full-height body view rendered inside `.drawer-view[data-drawer-view="<id>"]` */
  renderView?: (
    container: HTMLElement,
    snapshot: WorkbenchSnapshot,
    lang: "zh" | "en",
  ) => void | (() => void);
  onActivate?: () => void;
  onOpen?: () => void;
  onClose?: () => void;
}

// ── 1.4 Canvas Linkage & Render Extensions (`CanvasBridge`) ──

export interface CanvasNodeDecoratorResult {
  /** Short pill text drawn on the node card / 3D floating micro-pill */
  badgeText?: string;
  /** Hex color (`#F59E0B`, `#F43F5E`, `#38BDF8`, `#A855F7`, etc.) */
  colorHex: string;
  /** Optional ring halo around the node in 2D/3D */
  ringPulse?: boolean;
  /** Optional tooltip / subtitle */
  tooltip?: string;
  /** Rich badge definition */
  badge?: {
    text: string;
    accentHex?: string;
    bgColor?: string;
    borderColor?: string;
    color?: string;
  };
  /** Rich outer ring definition */
  ring?: {
    colorHex?: string;
    width?: number;
    dashed?: boolean;
  };
}

export interface CanvasNodeDecoratorExtension {
  id: string;
  evaluate: (
    node: NodeSpatialLayout,
    snapshot: WorkbenchSnapshot,
    lang: "zh" | "en",
  ) => CanvasNodeDecoratorResult | null;
}

export interface CanvasCardActionChipResult {
  key: string;
  tag: string;
  label: string;
  ctaText: string;
  accentHex: string;
  /** Optional MingCute icon key from `Icons` shown in the DOM detail inspector action bar. */
  icon?: IconName;
  onClick: (node: NodeSpatialLayout) => void;
}

export interface CanvasCardActionChipExtension {
  id: string;
  evaluate: (
    node: NodeSpatialLayout,
    snapshot: WorkbenchSnapshot,
    lang: "zh" | "en",
  ) => CanvasCardActionChipResult | null;
}

/** Something the workbench or host wants the active canvas view to bring into view. */
export type CanvasRevealTarget =
  | { readonly kind: "node"; readonly nodeId: string; readonly branchId?: string }
  | { readonly kind: "territory"; readonly caseId: string; readonly relPath?: string; readonly widenScope?: boolean }
  | { readonly kind: "whatIf"; readonly focus: WhatIfFocusTarget }
  | { readonly kind: "entity"; readonly entity: string }
  | {
      readonly kind: "timeSlice";
      /** The scrubber point being shown; `undefined` when there is none. */
      readonly point: TimelineKeyframePoint | undefined;
      readonly prevDate?: string | null;
      readonly isPlaybackRestart?: boolean;
      readonly paceFactor?: number;
      /** Whether the resulting built-in viewport is saved (default `true`). */
      readonly persist?: boolean;
    }
  | {
      readonly kind: "fit";
      /** Built-in view: reset the orbit inside the current space (default `false`). */
      readonly resetOrbit?: boolean;
    };

export type CanvasRelationKind =
  | "causes"
  | "supports"
  | "depends_on"
  | "links"
  | "falsifies"
  | "supersedes";

export interface CanvasRelationTokenStyle {
  readonly widthScale: number;
  readonly dash: { readonly period: number; readonly duty: number } | null;
  readonly fixedHex: string | null;
}

/** Semantic & theme color tokens supplied to a `canvas.view` plugin. */
export interface CanvasViewTokens {
  readonly themeId: string;
  readonly theme: CanvasThemeTokens;
  readonly classes: Readonly<Record<import("../types.ts").NodeClass, string>>;
  readonly status: Readonly<{
    active: string;
    stale: string;
    falsified: string;
    folded: string;
  }>;
  readonly relations: Readonly<Record<CanvasRelationKind, CanvasRelationTokenStyle>>;
  readonly branches: readonly CanvasThemeBranchSwatch[];
}

/** Dimensions and pixel ratio passed to `CanvasViewHandle.resize`. */
export interface CanvasViewSize {
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
}

/** Stable identity of a rendered node. Main and a local step may share a document ID. */
export interface CanvasViewNodeRef {
  readonly nodeId: string;
  readonly branchId: string;
}

/** Shared workbench state observed by an active `canvas.view` plugin. */
export interface CanvasViewState {
  readonly projectId: string | null;
  readonly branchId: string;
  readonly showAllWhatIfBranches: boolean;
  readonly scrubberTimestamp: string | null;
  readonly highlightedEntity: string | null;
  readonly scope: "project" | "file";
  readonly activeFilePath: string;
  /** Effective non-source canvas document (`cases/` or `principles/`) anchored under `"file"` scope. */
  readonly activeCanvasDocRelPath?: string;
  readonly selectedNodeIds: readonly string[];
  readonly focusedNodeId: string | null;
  readonly hoveredNodeId: string | null;
  /** Exact identities when supported by the host. The ID-only fields remain document-scoped. */
  readonly selectedNodes?: readonly CanvasViewNodeRef[];
  readonly focusedNode?: CanvasViewNodeRef | null;
  readonly hoveredNode?: CanvasViewNodeRef | null;
  readonly spotlight: readonly string[] | null;
  readonly lang: "zh" | "en";
  /** Monotonic counter bumped when user-selected built-in entity avatars change for the active project. */
  readonly entityAvatarVersion?: number;
}

export interface CanvasViewChangeEvent {
  readonly state: CanvasViewState;
  readonly graphChanged: boolean;
  readonly themeChanged: boolean;
}

/** Handle returned by `CanvasViewExtension.mount()` to receive reveal, resize, and dispose calls. */
export interface CanvasViewHandle {
  /** A view can protect its filters or an active gesture from automatic focus. */
  canAutoReveal?(): boolean;
  reveal(target: CanvasRevealTarget): void;
  resize?(size: CanvasViewSize): void;
  dispose(): void;
}

export interface CanvasViewHoverAnchor {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly cx: number;
  readonly cy: number;
}

export interface CanvasViewRiskSummary {
  readonly riskScore: number;
  readonly level: "critical" | "warning" | "healthy";
  readonly reasons: readonly string[];
}

/** Host capability surface provided to an active `canvas.view` plugin. */
export interface CanvasViewApi {
  readonly vault: VaultBridge;
  getSnapshot(): WorkbenchSnapshot;
  getState(): CanvasViewState;
  onChange(cb: (event: CanvasViewChangeEvent) => void): Disposable;
  select(nodeIds: readonly string[], options?: { pinDetail?: boolean }): void;
  selectNodes?(nodes: readonly CanvasViewNodeRef[], options?: { pinDetail?: boolean }): void;
  hover(nodeId: string | null, branchId?: string): void;
  openNode(nodeId: string, branchId?: string): Promise<void>;
  openDocument(relPath: string, line?: number): Promise<void>;
  getTokens(): CanvasViewTokens;
  getNodeDecorators(node: NodeSpatialLayout): CanvasNodeDecoratorResult[];
  evaluateDocScope(
    caseId: string,
    relPath?: string,
    tier?: string,
  ): { isActiveDoc: boolean; isDimmedOtherDoc: boolean; isSelectable: boolean };
  isNodeKnownAtCurrentTime(node: NodeSpatialLayout): boolean;
  isNodeVisibleInActiveBranch(node: NodeSpatialLayout): boolean;
  getNodeStatusAtCurrentTime(node: NodeSpatialLayout): string;
  createNodeDecoratorResolver(): (node: NodeSpatialLayout) => CanvasNodeDecoratorResult[];
  getWhatIfBranches(): WhatIfBranchDetail[];
  /** Returns an offline `data:image/svg+xml` URI for the entity's built-in avatar in the active project. */
  getEntityAvatarDataUri?(entityName: string, size?: number): string;
  toggleEntityFilter?(entityName: string): void;
  openSourceCitation?(rawSourceRef: string, originNodeId?: string, originBranchId?: string): Promise<void>;
  openNodeInspector?(opts: {
    mode: "create" | "edit";
    nodeId?: string;
    caseId?: string;
    branchId?: string;
    defaultKind?: string;
    defaultMaturity?: "draft" | "working" | "settled";
  }): void;
  revalidateStaleNode?(params: {
    caseId: string;
    nodeId: string;
    branchId?: string;
    content?: string;
  }): void;
  updateNodeField?(params: {
    caseId: string;
    nodeId: string;
    branchId?: string;
    maturity?: "draft" | "working" | "settled";
    kind?: string;
  }): Promise<boolean>;
  discussNodesWithAgent?(nodeIds: readonly string[]): void;
  /** Open the host preview. The plugin cannot read or write the clipboard here. */
  previewMcpSelection?(): void;
  locateOnSpatialCanvas?(nodeIds: readonly string[]): void;
  locateNodesOnSpatialCanvas?(nodes: readonly CanvasViewNodeRef[]): void;
  openSidebarDocs?(): void;
  openAgentStage?(): void;
  hoverPeek?(nodeId: string | null, branchId?: string, anchor?: CanvasViewHoverAnchor): void;
  suppressHoverPeek?(autoResumeMs?: number): void;
  getRiskAssessment?(nodeId: string): CanvasViewRiskSummary | null;
  /** Switches the workbench document scope (`"project"` vs `"file"`), keeping toolbar, timeline, and persistence in sync. */
  setScope?(scope: "project" | "file"): void;
}

/** Full-pane replacement view slot (`docs/modules/canvas-engine.md`). */
export interface CanvasViewExtension {
  readonly id: string;
  readonly label: string | { readonly zh: string; readonly en: string };
  readonly shortLabel?: string | { readonly zh: string; readonly en: string };
  readonly badge?: string;
  readonly icon?: IconName | string;
  readonly order?: number;
  readonly description?: string | { readonly zh: string; readonly en: string };
  mount(host: HTMLElement, api: CanvasViewApi): CanvasViewHandle;
}

export interface CanvasLayoutExtension {
  id: string;
  label: string | { zh: string; en: string };
  computeNodeOffsets: (params: {
    nodes: NodeSpatialLayout[];
    edges: SceneEdge[];
    mode: "2d" | "3d";
  }) => Map<string, { dx: number; dy: number }>;
}

export interface CanvasToolbarItemExtension {
  id: string;
  label: string | { zh: string; en: string };
  icon?: IconName | string;
  active?: () => boolean;
  onClick: () => void;
}

// ── 1.5 Editor, Agent & Command Extensions ──

export interface EditorTokenRuleExtension {
  id: string;
  regex: RegExp;
  kind: string;
  formatLabel: (match: RegExpExecArray) => string;
  colorHex?: string;
}

export interface DocHeaderActionExtension {
  id: string;
  label: string | { zh: string; en: string };
  icon?: IconName | string;
  onClick: (relPath: string, content: string) => void;
}

export interface AgentSlashCommandExtension {
  command: string; // e.g. "/risk"
  description: string | { zh: string; en: string };
  execute: (args: string, snapshot: WorkbenchSnapshot) => Promise<string> | string;
}

export type AgentToolRisk = "read" | "view" | "write" | "danger";

export interface AgentToolExtension {
  name: string;
  description: string | { zh: string; en: string };
  /** Optional JSON Schema (TypeBox-compatible) passed directly to model tool declarations. */
  parameters?: Record<string, unknown>;
  /** Explicit permission risk class for `classifyToolCall` / `gateFor`; defaults to `"write"`. */
  risk?: AgentToolRisk;
  execute: (
    params: Record<string, unknown>,
    snapshot: WorkbenchSnapshot,
  ) => Promise<unknown> | unknown;
}

export interface CommandExtension {
  id: string;
  title: string | { zh: string; en: string };
  shortcut?: string;
  run: () => void;
}

export interface LintRuleFinding {
  id?: string;
  ruleId?: string;
  pluginId?: string;
  code: string;
  severity: "info" | "warn" | "error";
  nodeId?: string;
  caseId?: string;
  message: string;
}

export interface LintRuleExtension {
  id: string;
  title: string | { zh: string; en: string };
  description?: string | { zh: string; en: string };
  evaluate: (snapshot: WorkbenchSnapshot, lang: "zh" | "en") => LintRuleFinding[];
}

export interface SourceImporterInput {
  sourceName?: string;
  mimeType?: string;
  content: string;
  targetDir?: string;
  metadata?: Record<string, unknown>;
}

export interface ImportedSourceDraft {
  sourceId: string;
  title: string;
  content: string;
  parentDir?: string;
  linkedCaseId?: string;
}

export interface SourceImporterExtension {
  id: string;
  label: string | { zh: string; en: string };
  description?: string | { zh: string; en: string };
  extensions?: string[];
  accepts?: (input: SourceImporterInput) => boolean;
  importSources: (
    input: SourceImporterInput,
    snapshot: WorkbenchSnapshot,
    lang: "zh" | "en",
  ) => Promise<ImportedSourceDraft[]> | ImportedSourceDraft[];
}

export interface ExportedVaultArtifact {
  filename: string;
  mimeType: string;
  content: string;
}

export interface VaultExporterExtension {
  id: string;
  label: string | { zh: string; en: string };
  description?: string | { zh: string; en: string };
  format: "markdown" | "json" | "csv" | (string & {});
  exportVault: (
    snapshot: WorkbenchSnapshot,
    lang: "zh" | "en",
    options?: Record<string, unknown>,
  ) => Promise<ExportedVaultArtifact> | ExportedVaultArtifact;
}

export interface RecallSeedCandidate {
  nodeId: string;
  /** Positive relevance / cosine similarity score (higher is better). */
  score: number;
  /** Optional causal hop cap for semantic-only seeds (clamped to `hop_depth`; defaults to 1 in core). */
  maxHops?: number;
}

export interface RecallSeedQueryContext {
  projectId: string;
  branchId: string;
  query?: string;
  queries: string[];
  entities: string[];
  caseIds: string[];
  tags: string[];
  classes?: string[];
  maturity?: string[];
  asOfTime?: string;
  hopDepth?: number;
  includePrinciples?: boolean;
  includeFolded?: boolean;
  limit: number;
}

export interface RecallSeedProviderExtension {
  id: string;
  label: string | { zh: string; en: string };
  description?: string | { zh: string; en: string };
  /** Optional per-call timeout cap in ms (default 2500ms; fails open to lexical recall on timeout/error). */
  timeoutMs?: number;
  findSeeds: (
    ctx: RecallSeedQueryContext,
    snapshot: WorkbenchSnapshot,
  ) => Promise<RecallSeedCandidate[]> | RecallSeedCandidate[];
}

export interface PluginSlotTypeMap {
  "sidebar.tab": SidebarTabExtension;
  "sidebar.headerAction": SidebarHeaderActionSpec;
  "bottomDock.tab": BottomDockTabExtension;
  "rightDrawer.tab": RightDrawerTabExtension;
  "canvas.decorator": CanvasNodeDecoratorExtension;
  "canvas.cardChip": CanvasCardActionChipExtension;
  "canvas.view": CanvasViewExtension;
  "canvas.layout": CanvasLayoutExtension;
  "canvas.style": CanvasStyleModule;
  "canvas.toolbar": CanvasToolbarItemExtension;
  "editor.tokenRule": EditorTokenRuleExtension;
  "editor.headerAction": DocHeaderActionExtension;
  "agent.tool": AgentToolExtension;
  "agent.slashCommand": AgentSlashCommandExtension;
  command: CommandExtension;
  "lint.rule": LintRuleExtension;
  "source.importer": SourceImporterExtension;
  "vault.exporter": VaultExporterExtension;
  "recall.seedProvider": RecallSeedProviderExtension;
}

// ── 1.6 Bidirectional Bridges (`CanvasBridge`, `EditorBridge`, `AgentBridge`, `VaultBridge`, `UiPrimitiveFactory`) ──

export interface CanvasBridge {
  getSelectedNodeIds(): string[];
  getHoveredNodeId(): string | null;
  getViewportState(): {
    mode: "2d" | "3d";
    zoom: number;
    panX: number;
    panY: number;
    layoutAlgo: string;
    themeId: string;
  };
  focusNode(
    nodeId: string,
    options?: { select?: boolean; pinDetailCard?: boolean; openDoc?: boolean },
  ): void;
  focusTerritory(caseId: string): void;
  selectNodes(nodeIds: string[], options?: { pinDetailCard?: boolean }): void;
  pulseNodes(nodeIds: string[], colorHex?: string): void;
  setSpotlight(nodeIds: Iterable<string> | null): void;
  getSpotlight(): ReadonlySet<string> | null;
  isSpotlightOwner?(): boolean;
  setViewportDimension(mode: "2d" | "2.5d" | "3d"): void;
  setLayoutAlgorithm(algoId: string): void;

  // Reactive Canvas -> Plugin subscriptions
  onNodeSelect(
    cb: (event: { selectedNodeIds: string[]; focusedNode: NodeSpatialLayout | null }) => void,
  ): Disposable;
  onNodeHover(cb: (node: NodeSpatialLayout | null) => void): Disposable;
  onTerritoryClick(cb: (territory: { caseId: string; relPath: string }) => void): Disposable;
  onCameraDimensionChange(cb: (mode: "2d" | "3d") => void): Disposable;
  onTemporalChange(cb: (scrubberTimestamp: string) => void): Disposable;
  onGraphChange(cb: (snapshot: WorkbenchSnapshot) => void): Disposable;
}

export interface EditorBridge {
  getActiveFile(): { relPath: string; content: string };
  openFile(relPath: string, options?: { line?: number; expandDrawer?: boolean }): Promise<void>;
  scrollToNode(nodeId: string): void;
  replaceActiveFileBody(newBodyOrFullMarkdown: string): boolean;
  insertTextAtCursor(text: string): boolean;
}

export interface AgentBridge {
  openAgentWithPrompt(prompt: string): void;
}

export interface PluginOpenModalOptions {
  id?: string;
  title: string;
  subtitle?: string;
  bodyHtml: string;
  confirmText?: string;
  cancelText?: string;
  onConfirm?: (modalEl: HTMLElement) => void | boolean | Promise<void | boolean>;
}

export interface UiPrimitiveFactory {
  showToast(message: string, badge?: string): void;
  openModal(options: PluginOpenModalOptions): void;
  activateSidebarTab(tabId: string): void;
  activateBottomDockTab(tabId: string, expandLayer2?: boolean): void;
  getBottomDockState(): BottomDockUiState;
  setBottomDockOpen(open: boolean, options?: SetBottomDockOpenOptions): void;
  holdBottomDockOpen(options?: HoldBottomDockOpenOptions): Disposable;
  activateRightDrawerTab(tabId: string, expandMode?: "temporary" | "pinned"): void;
  refreshPanels(): void;
  renderIcon(icon: IconName | string): string;
  primitives: {
    renderBadgeHtml: typeof renderShadcnBadgeHtml;
    renderButtonHtml: typeof renderShadcnButtonHtml;
    renderCardHtml: typeof renderShadcnCardHtml;
    renderInputHtml: typeof renderShadcnInputHtml;
    renderSwitchHtml: typeof renderShadcnSwitchHtml;
  };
}

export type PluginStorageScope = "global" | "project";

export interface PluginStorageScopeOptions {
  scope?: PluginStorageScope;
}

export interface PersistedGlobalPluginStore {
  version: number;
  enabledMap: Record<string, boolean>;
  settings: Record<string, Record<string, unknown>>;
  kv: Record<string, Record<string, unknown>>;
}

export interface PersistedProjectPluginStore {
  version: number;
  settings: Record<string, Record<string, unknown>>;
  kv: Record<string, Record<string, unknown>>;
}

export interface PluginStateBundle {
  globalUnavailable?: boolean;
  projectUnavailable?: boolean;
  global: PersistedGlobalPluginStore;
  project: PersistedProjectPluginStore;
  projectId: string | null;
  projectRoot: string | null;
}

export interface PluginPersistenceBackend {
  load(projectId?: string | null): Promise<PluginStateBundle>;
  saveGlobal(state: PersistedGlobalPluginStore): Promise<void>;
  mergeSemanticSourceIndexConsent?(projectRoot: string, builtin: boolean): Promise<PersistedGlobalPluginStore>;
  saveProject(projectId: string, state: PersistedProjectPluginStore, projectRoot: string): Promise<void>;
}

export interface PluginScopedStorage {
  get<T>(key: string, fallback: T, options?: PluginStorageScopeOptions): T;
  set<T>(key: string, value: T, options?: PluginStorageScopeOptions): void;
  remove(key: string, options?: PluginStorageScopeOptions): void;
}

export interface PluginSettingsBridge {
  get<T = unknown>(key: string, fallback?: T, options?: PluginStorageScopeOptions): T;
  set<T = unknown>(key: string, value: T, options?: PluginStorageScopeOptions): void;
  reset(key?: string, options?: PluginStorageScopeOptions): void;
  getAll(): Record<string, unknown>;
  hasProjectOverride?(key: string): boolean;
  onChange(cb: (key: string, value: unknown) => void): Disposable;
}

export interface VaultNodeFilter {
  status?: NodeSpatialLayout["status"];
  caseId?: string;
  branchId?: string;
  class?: NodeSpatialLayout["class"];
  kind?: string;
  maturity?: NodeSpatialLayout["maturity"];
  tier?: string;
  track?: string;
  hasSources?: boolean;
}

export interface VaultBridge {
  /** O(1) indexed lookup of a single node by ID (accepts with or without leading `#`) */
  getNode(nodeId: string): NodeSpatialLayout | null;
  /** Queries scene nodes with declarative multi-field filtering */
  getNodes(filter?: VaultNodeFilter): NodeSpatialLayout[];
  /** O(1) indexed lookup of scene edges (all edges or those connected to `nodeId`) */
  getEdges(nodeId?: string): SceneEdge[];
  /** O(1) indexed lookup of direct upstream parent node IDs (without leading `#`) */
  getUpstreamIds(nodeId: string): string[];
  /** O(1) indexed lookup of transitive downstream dependent node IDs (without leading `#`) */
  getDownstreamIds(nodeId: string): string[];
  /** O(1) indexed lookup of node degree (`in`, `out`, `total`) */
  getNodeDegree(nodeId: string): { in: number; out: number; total: number };
  /** Full-text substring filter across node ID, content, track, and sources */
  searchNodes(query: string): NodeSpatialLayout[];
  /** O(1) indexed Vault file listing (optionally filtered by tier `case` | `source` | `principle`) */
  listFiles(kind?: VaultFileEntry["kind"]): VaultFileEntry[];
}

export interface PluginContext {
  readonly pluginId: string;
  readonly manifest: KeystavePluginManifest;
  readonly subscriptions: DisposableStore;
  readonly canvas: CanvasBridge;
  readonly editor: EditorBridge;
  readonly agent: AgentBridge;
  readonly vault: VaultBridge;
  readonly ui: UiPrimitiveFactory;
  readonly storage: PluginScopedStorage;
  readonly settings: PluginSettingsBridge;

  getSnapshot(): WorkbenchSnapshot;
  getLang(): "zh" | "en";

  // Inter-plugin typed service registry
  registerService<T = unknown>(serviceId: string, implementation: T): Disposable;
  getService<T = unknown>(serviceId: string): T | undefined;

  // Registration APIs (all automatically tracked in `ctx.subscriptions`)
  registerSidebarTab(ext: SidebarTabExtension): Disposable;
  registerSidebarHeaderAction(ext: SidebarHeaderActionSpec): Disposable;
  registerBottomDockTab(ext: BottomDockTabExtension): Disposable;
  registerRightDrawerTab(ext: RightDrawerTabExtension): Disposable;
  registerCanvasDecorator(ext: CanvasNodeDecoratorExtension): Disposable;
  registerCardActionChip(ext: CanvasCardActionChipExtension): Disposable;
  /** Registers a full-pane replacement canvas view (`docs/modules/canvas-engine.md`). */
  registerCanvasView(ext: CanvasViewExtension): Disposable;
  registerLayoutAlgorithm(ext: CanvasLayoutExtension): Disposable;
  /**
   * Adds a canvas style module (an SDF shader module or a territory props painter) that themes can name
   * in `modules` (`docs/modules/canvas-engine.md` §2.2). Throws on an invalid or duplicate module.
   */
  registerCanvasStyle(ext: CanvasStyleModule): Disposable;
  registerCanvasToolbarItem(ext: CanvasToolbarItemExtension): Disposable;
  registerEditorTokenRule(ext: EditorTokenRuleExtension): Disposable;
  registerDocHeaderAction(ext: DocHeaderActionExtension): Disposable;
  registerAgentTool(ext: AgentToolExtension): Disposable;
  registerSlashCommand(ext: AgentSlashCommandExtension): Disposable;
  registerCommand(ext: CommandExtension): Disposable;
  registerLintRule(ext: LintRuleExtension): Disposable;
  registerSourceImporter(ext: SourceImporterExtension): Disposable;
  registerVaultExporter(ext: VaultExporterExtension): Disposable;
  registerRecallSeedProvider(ext: RecallSeedProviderExtension): Disposable;
}

export interface KeystavePluginDefinition {
  manifest: KeystavePluginManifest;
  activate(ctx: PluginContext): void | Promise<void>;
  deactivate?(): void | Promise<void>;
}

/** Typed identity helper for authoring bundled plugins */
export function defineKeystavePlugin(def: KeystavePluginDefinition): KeystavePluginDefinition {
  return def;
}

// ============================================================================
// 2. Persisted Registry State & Installed Plugin Records
// ============================================================================

export const PLUGIN_REGISTRY_STORAGE_KEY = "keystave_plugin_registry_v1";

export interface PersistedPluginRegistryState {
  enabledMap: Record<string, boolean>;
}

export interface InstalledPluginRecord {
  definition: KeystavePluginDefinition;
  enabled: boolean;
  active: boolean;
  state: PluginLifecycleState;
  trustTier: PluginTrustTier;
  error?: string | null;
}

// ============================================================================
// 3. Host Environment Adapter Interface
// ============================================================================

export interface PluginHostEnvironment {
  getSnapshot: () => WorkbenchSnapshot;
  getLiveActiveFileContent?: () => string;
  getLang: () => "zh" | "en";
  getSelectedNodeIds: () => string[];
  getHoveredNodeId: () => string | null;
  getViewportState: () => {
    mode: "2d" | "3d";
    zoom: number;
    panX: number;
    panY: number;
    layoutAlgo: string;
    themeId: string;
  };
  focusNode: (
    nodeId: string,
    options?: { select?: boolean; pinDetailCard?: boolean; openDoc?: boolean },
  ) => void;
  focusTerritory: (caseId: string) => void;
  selectNodes: (nodeIds: string[], options?: { pinDetailCard?: boolean }) => void;
  pulseNodes: (nodeIds: string[], colorHex?: string) => void;
  setSpotlight: (nodeIds: Set<string> | null) => void;
  getSpotlight: () => ReadonlySet<string> | null;
  setViewportDimension: (mode: "2d" | "2.5d" | "3d") => void;
  setLayoutAlgorithm: (algoId: string) => void;
  /** Installs a `canvas.style` module and returns its uninstall function; absent in hosts without a canvas. */
  registerCanvasStyle?: (module: CanvasStyleModule) => () => void;
  openFile: (relPath: string, options?: { line?: number; expandDrawer?: boolean }) => Promise<void>;
  scrollToNode: (nodeId: string) => void;
  replaceActiveFileBody?: (newBodyOrFullMarkdown: string) => boolean;
  insertTextAtCursor?: (text: string) => boolean;
  openAgentWithPrompt: (prompt: string) => void;
  showToast: (message: string, badge?: string) => void;
  activateSidebarTab: (tabId: string) => void;
  activateBottomDockTab: (tabId: string, expandLayer2?: boolean) => void;
  getBottomDockState?: () => BottomDockUiState;
  setBottomDockOpen?: (open: boolean, options?: SetBottomDockOpenOptions) => void;
  setBottomDockPluginHold?: (
    held: boolean,
    options?: { closeIfUnheld?: boolean; lockOutsideClick?: boolean },
  ) => void;
  activateRightDrawerTab: (tabId: string, expandMode?: "temporary" | "pinned") => void;
  /** Optional React/Base UI modal bridge (`PluginModalHost.tsx`); returns true when handled. */
  openModal?: (
    options: PluginOpenModalOptions & {
      pluginId: string;
      onError?: (err: unknown) => void;
    },
  ) => boolean;
  closePluginModals?: (pluginId: string) => void;
  /** Optional host-backed persistence adapter (`plugins.json` + `.keystave/plugin-state.json`). */
  persistenceBackend?: PluginPersistenceBackend;
  /** Optional host bridge used by `runSourceImporter` when writing drafts to `sources/`. */
  createSourceFile?: (
    draft: ImportedSourceDraft, origin: import("../workbench/core/projectScope.ts").ProjectScope,
  ) => Promise<boolean>;
  onSlotsChanged?: () => void;
  /** Called whenever a registered `canvas.view` extension is disposed (plugin stop, reload, or circuit-break). */
  onCanvasViewUnregistered?: (viewId: string) => void;
}

// ============================================================================
// 4. Pure Sanitization, Localization & Signature Utilities
// ============================================================================

export function escapePluginHtml(raw: unknown): string {
  const s = String(raw ?? "");
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Sanitizes an HTML fragment provided by a plugin (e.g. `openModal.bodyHtml`) by stripping
 * dangerous active/external tags (`script`, `iframe`, `object`, `embed`, `style`, `link`, `base`,
 * `meta`, `foreignObject`), `on*` event attributes, `srcdoc`, and dangerous URI schemes.
 * When a browser DOM `<template>` parser is available, walks the parsed DOM tree as well.
 */
export function sanitizePluginHtmlFragment(rawHtml: unknown): string {
  const html = String(rawHtml ?? "");
  const FORBIDDEN_TAG_RE =
    /<\s*(script|iframe|object|embed|style|link|base|meta|foreignObject)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi;
  const FORBIDDEN_UNPAIRED_TAG_RE =
    /<\s*\/?\s*(script|iframe|object|embed|style|link|base|meta|foreignObject)\b[^>]*\/?\s*>/gi;
  let cleaned = html
    .replace(FORBIDDEN_TAG_RE, "")
    .replace(FORBIDDEN_UNPAIRED_TAG_RE, "")
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s+srcdoc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(
      /(href|src|action|xlink:href|formaction)\s*=\s*(?:"\s*(?:javascript|vbscript|data\s*:\s*(?:text\/html|image\/svg\+xml))[^"]*"|'\s*(?:javascript|vbscript|data\s*:\s*(?:text\/html|image\/svg\+xml))[^']*'|(?:javascript|vbscript|data\s*:\s*(?:text\/html|image\/svg\+xml))[^\s>]*)/gi,
      '$1="#"',
    );

  if (typeof document !== "undefined" && typeof document.createElement === "function") {
    const tpl = document.createElement("template") as unknown as {
      innerHTML: string;
      content?: { querySelectorAll?: (selector: string) => Iterable<Element> };
    };
    if (tpl?.content && typeof tpl.content.querySelectorAll === "function") {
      tpl.innerHTML = cleaned;
      for (const bad of Array.from(
        tpl.content.querySelectorAll("script,iframe,object,embed,style,link,base,meta,foreignObject"),
      )) {
        bad.remove();
      }
      for (const el of Array.from(tpl.content.querySelectorAll("*"))) {
        for (const attr of Array.from(el.attributes ?? [])) {
          const name = attr.name.toLowerCase();
          if (name.startsWith("on") || name === "srcdoc") {
            el.removeAttribute(attr.name);
            continue;
          }
          if (
            name === "href" ||
            name === "src" ||
            name === "action" ||
            name === "xlink:href" ||
            name === "formaction"
          ) {
            const compact = attr.value.replace(/[\s\u0000-\u001F]+/g, "").toLowerCase();
            if (
              compact.startsWith("javascript:") ||
              compact.startsWith("vbscript:") ||
              compact.startsWith("data:text/html") ||
              compact.startsWith("data:image/svg+xml")
            ) {
              if (name === "href" || name === "action") {
                el.setAttribute(attr.name, "#");
              } else {
                el.removeAttribute(attr.name);
              }
            }
          }
        }
      }
      cleaned = tpl.innerHTML;
    }
  }
  return cleaned;
}

/**
 * Safely formats Markdown / plain-text output returned by plugin `agent.slashCommand` or `agent.tool`
 * into HTML with `<code>#node-id</code>` tokens ready for `linkifyAgentRefs`, while escaping raw HTML tags.
 */
export function formatPluginAgentMarkdownToHtml(raw: unknown): string {
  const text = String(raw ?? "").trim();
  if (!text) return "";

  const formatInline = (line: string): string => {
    let escaped = escapePluginHtml(line);
    escaped = escaped.replace(
      /(^|[^a-zA-Z0-9_&`])#([a-zA-Z0-9_-]+)/g,
      (_m, prefix: string, nodeId: string) => `${prefix}<code>#${nodeId}</code>`,
    );
    escaped = escaped.replace(/`([^`]+)`/g, (_m, code: string) => `<code>${code}</code>`);
    escaped = escaped.replace(
      /\*\*([^*]+)\*\*/g,
      (_m, bold: string) => `<strong>${bold}</strong>`,
    );
    return escaped;
  };

  const lines = text.split(/\r?\n/);
  const htmlParts: string[] = [];
  let inList = false;

  const closeListIfNeeded = () => {
    if (inList) {
      htmlParts.push("</ul>");
      inList = false;
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      closeListIfNeeded();
      continue;
    }
    const headingMatch = trimmed.match(/^#{1,4}\s+(.+)$/);
    if (headingMatch) {
      closeListIfNeeded();
      htmlParts.push(`<h4>${formatInline(headingMatch[1])}</h4>`);
      continue;
    }
    const bulletMatch = trimmed.match(/^[-*]\s+(.+)$/);
    if (bulletMatch) {
      if (!inList) {
        htmlParts.push("<ul>");
        inList = true;
      }
      htmlParts.push(`<li>${formatInline(bulletMatch[1])}</li>`);
      continue;
    }
    closeListIfNeeded();
    htmlParts.push(`<p>${formatInline(trimmed)}</p>`);
  }
  closeListIfNeeded();
  return htmlParts.join("");
}

/**
 * Fast O(V + E + F) 32-bit FNV-1a structural checksum across all scene nodes, edges, and vault files.
 * Guarantees 100% cache invalidation whenever any node (including middle nodes), edge polarity,
 * content string, or `@source` citation list changes.
 */
export function computeSnapshotStructuralHash(snap: WorkbenchSnapshot | null | undefined): string {
  if (!snap) return "0";
  let h = 0x811c9dc5;
  const feedStr = (s: string | undefined | null) => {
    if (!s) return;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
  };
  const feedSep = () => {
    h ^= 0x7c;
    h = Math.imul(h, 0x01000193);
  };

  for (const n of snap.scene?.nodes ?? []) {
    feedStr(n.node_id);
    feedSep();
    feedStr(n.branch_id ?? "main");
    feedSep();
    feedStr(n.is_branch_step === undefined ? "" : n.is_branch_step ? "step" : "base");
    feedSep();
    feedStr(n.case_id);
    feedSep();
    feedStr(n.status);
    feedSep();
    feedStr(n.tier ?? "");
    feedSep();
    feedStr(String(n.rank ?? 0));
    feedSep();
    feedStr(n.class);
    feedSep();
    feedStr(n.kind);
    feedSep();
    feedStr(n.maturity ?? "working");
    feedSep();
    feedStr(n.track);
    feedSep();
    feedStr(n.event_time);
    feedSep();
    feedStr(n.invalidated_at ?? "");
    feedSep();
    feedStr(n.content);
    feedSep();
    for (const src of n.sources ?? []) {
      feedStr(src);
      feedSep();
    }
  }

  for (const e of snap.scene?.edges ?? []) {
    feedStr(e.source_id);
    feedSep();
    feedStr(e.target_id);
    feedSep();
    feedStr(e.branch_id ?? "main");
    feedSep();
    feedStr(e.polarity);
    feedSep();
    feedStr(e.relation);
    feedSep();
  }

  for (const vf of snap.vault_files ?? []) {
    feedStr(vf.id);
    feedSep();
    feedStr(vf.rel_path);
    feedSep();
    feedStr(vf.kind);
    feedSep();
    feedStr(vf.title);
    feedSep();
  }

  feedStr(snap.highlighted_entity ?? "");
  return (h >>> 0).toString(16);
}

export function computeSnapshotCacheSignature(
  snap: WorkbenchSnapshot | null | undefined,
  lang: "zh" | "en" = "zh",
): string {
  if (!snap) return `empty|${lang}`;
  const r = snap.revisions;
  if (r && typeof r.scene === "number" && typeof r.files === "number") {
    return [
      "rev",
      r.scene,
      r.files,
      r.mutations ?? 0,
      r.config ?? 0,
      r.tray ?? 0,
      snap.active_project_id ?? "",
      snap.active_branch_id ?? "main",
      snap.show_what_if_overlay ? "1" : "0",
      snap.scrubber_timestamp ?? "LIVE",
      snap.highlighted_entity ?? "",
      snap.active_file_path ?? "",
      lang,
    ].join("|");
  }
  const nodes = snap.scene?.nodes ?? [];
  const edges = snap.scene?.edges ?? [];
  const mutCount = snap.overview?.recent_mutations?.length ?? 0;
  const latestMutId = snap.overview?.recent_mutations?.[0]?.mutation_id ?? "";
  return [
    snap.active_project_id ?? "",
    snap.active_branch_id ?? "main",
    snap.scrubber_timestamp ?? "LIVE",
    snap.active_file_path ?? "",
    lang,
    nodes.length,
    edges.length,
    snap.overview?.active_nodes ?? 0,
    snap.overview?.stale_nodes ?? 0,
    snap.overview?.falsified_nodes ?? 0,
    mutCount,
    latestMutId,
    computeSnapshotStructuralHash(snap),
  ].join("|");
}

export function resolveLocalizedText(
  text: string | { zh: string; en: string } | undefined,
  lang: "zh" | "en",
): string {
  if (!text) return "";
  if (typeof text === "string") return text;
  return lang === "zh" ? text.zh : text.en;
}

export function resolvePluginIconSvg(icon: IconName | string | undefined): string {
  if (!icon) return Icons.sparkles;
  if (icon in Icons) {
    return (Icons as Record<string, string>)[icon] ?? Icons.sparkles;
  }
  if (icon.trim().startsWith("<svg")) {
    return icon;
  }
  return Icons.sparkles;
}
