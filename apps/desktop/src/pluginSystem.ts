import { Icons, type IconName } from "./icons.ts";
import {
  BUILTIN_STATIC_SLOT_IDS,
  createBuiltinCorePlugins,
} from "./plugins/builtinCorePlugins.ts";
import {
  createDemoUrlCausalHeatmapPlugin,
  createDemoUrlEvidenceMatrixPlugin,
  resolvePresetUrlPluginDefinition,
} from "./plugins/presetUrlPlugins.ts";
import {
  type NodeRiskAssessment,
  type RiskEvaluationThresholds,
  clearRiskAssessmentMemoCache,
  createRiskRadarExtensionPlugin,
  evaluateSceneNodeDegrees,
  evaluateSceneRiskAssessments,
} from "./plugins/riskRadarPlugin.ts";
import {
  renderShadcnBadgeHtml,
  renderShadcnButtonHtml,
  renderShadcnCardHtml,
  renderShadcnInputHtml,
  renderShadcnSwitchHtml,
} from "./shadcnPrimitives.ts";
import type {
  MutationRecord,
  NodeSpatialLayout,
  SceneEdge,
  VaultFileEntry,
  WorkbenchSnapshot,
} from "./types.ts";

export {
  BUILTIN_STATIC_SLOT_IDS,
  clearRiskAssessmentMemoCache,
  createBuiltinCorePlugins,
  createDemoUrlCausalHeatmapPlugin,
  createDemoUrlEvidenceMatrixPlugin,
  createRiskRadarExtensionPlugin,
  evaluateSceneNodeDegrees,
  evaluateSceneRiskAssessments,
  type NodeRiskAssessment,
  type RiskEvaluationThresholds,
};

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
  | "canvas.overlay"
  | "canvas.layout"
  | "canvas.toolbar"
  | "overview.kpi"
  | "editor.tokenRule"
  | "editor.headerAction"
  | "agent.tool"
  | "agent.slashCommand"
  | "command";

export type PluginTrustTier = "builtin" | "official" | "third-party";

export interface PluginSettingFieldSpec {
  key: string;
  label: string | { zh: string; en: string };
  type: "boolean" | "number" | "select";
  default: boolean | number | string;
  min?: number;
  max?: number;
  step?: number;
  options?: Array<{ value: string; label: string | { zh: string; en: string } }>;
}

export interface KeystonePluginManifest {
  /** Globally unique plugin ID (e.g. `builtin.docs`, `ext.risk-radar`, `com.acme.custom`) */
  id: string;
  /** Display name (supports localized string or `{ zh, en }`) */
  name: string | { zh: string; en: string };
  version: string;
  description: string | { zh: string; en: string };
  author?: string;
  /** Source URL when loaded from a remote third-party endpoint */
  sourceUrl?: string;
  /** Trust tier (`builtin` core plugins cannot be uninstalled) */
  trustTier?: PluginTrustTier;
  /** Declared extension slots for UI transparency & capability enforcement */
  slots: PluginSlotKind[];
  /** Optional declarative settings schema rendered in `#settings-pane-plugins` and accessed via `ctx.settings` */
  settingsSchema?: PluginSettingFieldSpec[];
  /** Whether enabled by default on first boot */
  defaultEnabled?: boolean;
}

export interface Disposable {
  dispose(): void;
}

export class DisposableStore implements Disposable {
  private items: Disposable[] = [];
  private isDisposed = false;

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
        console.warn("[KeystonePluginHost] Disposable error:", err);
      }
    }
  }
}

// ── 1.1 Left Sidebar Extension Contracts (`#obsidian-ribbon` + `#obsidian-sidebar`) ──

export interface SidebarListItemSpec {
  id: string;
  title: string;
  subtitle?: string;
  metaRight?: string;
  badgeText?: string;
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
    onClick: () => void;
  }>;
  /** If true, mounts a search/filter input bar at top of the panel */
  searchable?: boolean;
  searchPlaceholder?: string | { zh: string; en: string };
  /** Built-in tabs that already have static HTML in `WorkbenchHud.ts` set `isStaticDom: true` */
  isStaticDom?: boolean;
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
  /** Built-in tabs (`timeline`, `what-if`) with existing static DOM set `isStaticDom: true` */
  isStaticDom?: boolean;
  /** Layer 1 right-side compact status summary */
  resolveSummary?: (snapshot: WorkbenchSnapshot, lang: "zh" | "en") => BottomDockSummaryData | null;
  /** Layer 2 (`66px` height) interactive control bar mount */
  renderPanel?: (container: HTMLElement, snapshot: WorkbenchSnapshot, lang: "zh" | "en") => void | (() => void);
  onActivate?: () => void;
  onOpen?: () => void;
}

// ── 1.3 Right Drawer Extension Contracts (`#obsidian-editor-pane`) ──

export interface RightDrawerTabExtension {
  /** View ID used in `data-right-view-btn="<id>"`, `data-for="<id>"`, `data-drawer-view="<id>"` */
  id: string;
  title: string | { zh: string; en: string };
  icon: IconName | string;
  order?: number;
  shortcut?: string;
  /** Built-in tabs (`doc`, `agent`) with existing static DOM set `isStaticDom: true` */
  isStaticDom?: boolean;
  /** Optional contextual action bar rendered inside `.drawer-head-actions[data-for="<id>"]` */
  renderHeaderActions?: (container: HTMLElement, snapshot: WorkbenchSnapshot, lang: "zh" | "en") => void;
  /** Main full-height body view rendered inside `.drawer-view[data-drawer-view="<id>"]` */
  renderView?: (container: HTMLElement, snapshot: WorkbenchSnapshot, lang: "zh" | "en") => void | (() => void);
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

export interface CanvasOverlayDrawParams {
  ctx: CanvasRenderingContext2D;
  mode: "2d" | "3d";
  zoom: number;
  panX: number;
  panY: number;
  animTick: number;
  snapshot: WorkbenchSnapshot;
  nodePositions: ReadonlyMap<string, { wx: number; wy: number; wz: number }>;
  projectPoint: (wx: number, wy: number, wz?: number) => { x: number; y: number };
}

export interface CanvasOverlayExtension {
  id: string;
  layer: "under-nodes" | "over-nodes";
  draw: (params: CanvasOverlayDrawParams) => void;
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

// ── 1.5 Overview KPI, Editor, Agent & Command Extensions ──

export interface OverviewKpiExtension {
  id: string;
  label: string | { zh: string; en: string };
  evaluate: (
    snapshot: WorkbenchSnapshot,
    lang: "zh" | "en",
  ) => {
    value: string;
    subtext?: string;
    tone?: "default" | "active" | "warning" | "danger";
    onClick?: () => void;
  };
}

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

export interface AgentToolExtension {
  name: string;
  description: string | { zh: string; en: string };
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

// ── 1.6 Bidirectional Bridges (`CanvasBridge`, `EditorBridge`, `AgentBridge`, `UiPrimitiveFactory`) ──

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
  /** Smoothly pans/glides the camera to center on `nodeId` and optionally selects/pins it */
  focusNode(
    nodeId: string,
    options?: { select?: boolean; pinDetailCard?: boolean; openDoc?: boolean },
  ): void;
  /** Smoothly pans the camera to center on a document territory `caseId` */
  focusTerritory(caseId: string): void;
  /** Programmatically selects one or more nodes on the canvas */
  selectNodes(nodeIds: string[], options?: { pinDetailCard?: boolean }): void;
  /** Triggers a temporary elevation & ring pulse on the specified nodes */
  pulseNodes(nodeIds: string[], colorHex?: string): void;
  /**
   * Sets a plugin-driven spotlight filter on the canvas:
   * - Pass an array/Set of `nodeIds` to keep those nodes at 1.0 alpha while dimming all other nodes.
   * - Pass `null` to clear the plugin spotlight filter and restore normal canvas brightness.
   */
  setSpotlight(nodeIds: Iterable<string> | null): void;
  getSpotlight(): ReadonlySet<string> | null;
  /** Returns true if this plugin is the current active owner of the canvas spotlight */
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
  /** Replaces the active Markdown file body (preserving YAML frontmatter if `newContent` has no frontmatter) and triggers sync */
  replaceActiveFileBody(newBodyOrFullMarkdown: string): boolean;
  /** Inserts `text` at the current CodeMirror cursor/selection (or appends to the active file if headless/unmounted) */
  insertTextAtCursor(text: string): boolean;
}

export interface AgentBridge {
  openCopilotWithPrompt(prompt: string): void;
}

export interface UiPrimitiveFactory {
  showToast(message: string, badge?: string): void;
  openModal(options: {
    id?: string;
    title: string;
    subtitle?: string;
    bodyHtml: string;
    confirmText?: string;
    cancelText?: string;
    onConfirm?: (modalEl: HTMLElement) => void | boolean | Promise<void | boolean>;
  }): void;
  activateSidebarTab(tabId: string): void;
  activateBottomDockTab(tabId: string, expandLayer2?: boolean): void;
  activateRightDrawerTab(tabId: string, expandMode?: "temporary" | "pinned"): void;
  /** Forces an immediate re-render of active dynamic plugin panels when local plugin state changes */
  refreshPanels(): void;
  renderIcon(icon: IconName | string): string;
  /** Editorial Obsidian UI helpers (strictly 4-sided 1px border + circular status dot, zero left-border highlights) */
  primitives: {
    renderBadgeHtml: typeof renderShadcnBadgeHtml;
    renderButtonHtml: typeof renderShadcnButtonHtml;
    renderCardHtml: typeof renderShadcnCardHtml;
    renderInputHtml: typeof renderShadcnInputHtml;
    renderSwitchHtml: typeof renderShadcnSwitchHtml;
  };
}

export interface PluginScopedStorage {
  get<T>(key: string, fallback: T): T;
  set<T>(key: string, value: T): void;
  remove(key: string): void;
}

export interface PluginSettingsBridge {
  get<T = unknown>(key: string, fallback?: T): T;
  set<T = unknown>(key: string, value: T): void;
  getAll(): Record<string, unknown>;
  onChange(cb: (key: string, value: unknown) => void): Disposable;
}

export interface VaultBridge {
  /** Looks up a single node by ID (accepts with or without leading `#`) */
  getNode(nodeId: string): NodeSpatialLayout | null;
  /** Queries scene nodes with optional status, caseId, or branchId filtering */
  getNodes(filter?: {
    status?: NodeSpatialLayout["status"];
    caseId?: string;
    branchId?: string;
  }): NodeSpatialLayout[];
  /** Returns scene edges (all edges or those connected to `nodeId`) */
  getEdges(nodeId?: string): SceneEdge[];
  /** Returns direct upstream parent node IDs (without leading `#`) */
  getUpstreamIds(nodeId: string): string[];
  /** Returns transitive downstream dependent node IDs (without leading `#`) */
  getDownstreamIds(nodeId: string): string[];
  /** Full-text substring filter across node ID, content, entities, and sources */
  searchNodes(query: string): NodeSpatialLayout[];
  /** Lists Vault files in the active project (optionally filtered by tier `case` | `source` | `principle`) */
  listFiles(kind?: VaultFileEntry["kind"]): VaultFileEntry[];
  /** Evaluates causal risk assessment for a specific node */
  getRiskAssessment(nodeId: string): NodeRiskAssessment | null;
}

export interface PluginContext {
  readonly pluginId: string;
  readonly manifest: KeystonePluginManifest;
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

  // Registration APIs (all automatically tracked in `ctx.subscriptions`)
  registerSidebarTab(ext: SidebarTabExtension): Disposable;
  registerSidebarHeaderAction(ext: SidebarHeaderActionSpec): Disposable;
  registerBottomDockTab(ext: BottomDockTabExtension): Disposable;
  registerRightDrawerTab(ext: RightDrawerTabExtension): Disposable;
  registerCanvasDecorator(ext: CanvasNodeDecoratorExtension): Disposable;
  registerCardActionChip(ext: CanvasCardActionChipExtension): Disposable;
  registerCanvasOverlay(ext: CanvasOverlayExtension): Disposable;
  registerLayoutAlgorithm(ext: CanvasLayoutExtension): Disposable;
  registerCanvasToolbarItem(ext: CanvasToolbarItemExtension): Disposable;
  registerOverviewKpi(ext: OverviewKpiExtension): Disposable;
  registerEditorTokenRule(ext: EditorTokenRuleExtension): Disposable;
  registerDocHeaderAction(ext: DocHeaderActionExtension): Disposable;
  registerAgentTool(ext: AgentToolExtension): Disposable;
  registerSlashCommand(ext: AgentSlashCommandExtension): Disposable;
  registerCommand(ext: CommandExtension): Disposable;
}

export interface KeystonePluginDefinition {
  manifest: KeystonePluginManifest;
  activate(ctx: PluginContext): void | Promise<void>;
  deactivate?(): void | Promise<void>;
}

/** SDK helper for authoring built-in or third-party plugins */
export function defineKeystonePlugin(def: KeystonePluginDefinition): KeystonePluginDefinition {
  return def;
}

// ============================================================================
// 2. Persisted Registry State & Installed Plugin Records
// ============================================================================

export const PLUGIN_REGISTRY_STORAGE_KEY = "keystone_plugin_registry_v1";

export interface PersistedPluginRegistryState {
  /** Master security toggle: whether loading & running third-party plugins from URLs is allowed */
  thirdPartyEnabled: boolean;
  /** Map of `pluginId -> enabled` */
  enabledMap: Record<string, boolean>;
  /** Third-party plugins installed from URLs */
  installedThirdPartyUrls: Array<{
    id: string;
    url: string;
    name: string;
    version: string;
    description: string;
    author?: string;
    slots: PluginSlotKind[];
    cachedSource?: string;
    installedAt: string;
  }>;
}

export interface InstalledPluginRecord {
  definition: KeystonePluginDefinition;
  enabled: boolean;
  active: boolean;
  trustTier: PluginTrustTier;
  sourceUrl?: string;
  cachedSource?: string;
  error?: string | null;
}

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
 * `<script>`, `<iframe>`, `<object>`, `<embed>` blocks, inline event handler attributes (`on*=`),
 * and `javascript:` / `vbscript:` URI schemes.
 */
export function sanitizePluginHtmlFragment(rawHtml: unknown): string {
  const html = String(rawHtml ?? "");
  return html
    .replace(/<\s*(script|iframe|object|embed)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, "")
    .replace(/<\s*(script|iframe|object|embed)\b[^>]*\/?\s*>/gi, "")
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(href|src|action)\s*=\s*(?:"\s*(?:javascript|vbscript):[^"]*"|'\s*(?:javascript|vbscript):[^']*')/gi, '$1="#"');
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
    // Standalone #node-id (before wrapping inline code / bold tags; ignores HTML numeric entities like &#39;)
    escaped = escaped.replace(
      /(^|[^a-zA-Z0-9_&`])#([a-zA-Z0-9_-]+)/g,
      (_m, prefix: string, nodeId: string) => `${prefix}<code>#${nodeId}</code>`,
    );
    // Inline code `...`
    escaped = escaped.replace(/`([^`]+)`/g, (_m, code: string) => `<code>${code}</code>`);
    // Bold **...**
    escaped = escaped.replace(/\*\*([^*]+)\*\*/g, (_m, bold: string) => `<strong>${bold}</strong>`);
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

export function computeSnapshotCacheSignature(
  snap: WorkbenchSnapshot | null | undefined,
  lang: "zh" | "en" = "zh",
): string {
  if (!snap) return `empty|${lang}`;
  const nodes = snap.scene?.nodes ?? [];
  const edges = snap.scene?.edges ?? [];
  const firstNode = nodes[0];
  const lastNode = nodes[nodes.length - 1];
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
    firstNode ? `${firstNode.node_id}:${firstNode.status}` : "",
    lastNode ? `${lastNode.node_id}:${lastNode.status}` : "",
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

// ============================================================================
// 3. Host Environment Adapter Interface (Connected by `browserEntry.ts`)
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
  openFile: (relPath: string, options?: { line?: number; expandDrawer?: boolean }) => Promise<void>;
  scrollToNode: (nodeId: string) => void;
  replaceActiveFileBody?: (newBodyOrFullMarkdown: string) => boolean;
  insertTextAtCursor?: (text: string) => boolean;
  openCopilotWithPrompt: (prompt: string) => void;
  showToast: (message: string, badge?: string) => void;
  activateSidebarTab: (tabId: string) => void;
  activateBottomDockTab: (tabId: string, expandLayer2?: boolean) => void;
  activateRightDrawerTab: (tabId: string, expandMode?: "temporary" | "pinned") => void;
  onSlotsChanged?: () => void;
}

// ============================================================================
// 4. `KeystonePluginHost` Micro-Kernel Implementation
// ============================================================================

export class KeystonePluginHost {
  private env: PluginHostEnvironment;
  private plugins = new Map<string, InstalledPluginRecord>();
  private activeDisposables = new Map<string, DisposableStore>();
  private thirdPartyEnabled = false;

  // Extension Slot Registries
  readonly sidebarTabs = new Map<string, { pluginId: string; ext: SidebarTabExtension }>();
  readonly sidebarHeaderActions = new Map<
    string,
    { pluginId: string; ext: SidebarHeaderActionSpec }
  >();
  readonly bottomDockTabs = new Map<string, { pluginId: string; ext: BottomDockTabExtension }>();
  readonly rightDrawerTabs = new Map<string, { pluginId: string; ext: RightDrawerTabExtension }>();
  readonly canvasDecorators = new Map<
    string,
    { pluginId: string; ext: CanvasNodeDecoratorExtension }
  >();
  readonly cardActionChips = new Map<
    string,
    { pluginId: string; ext: CanvasCardActionChipExtension }
  >();
  readonly canvasOverlays = new Map<string, { pluginId: string; ext: CanvasOverlayExtension }>();
  readonly layoutAlgorithms = new Map<string, { pluginId: string; ext: CanvasLayoutExtension }>();
  readonly canvasToolbarItems = new Map<
    string,
    { pluginId: string; ext: CanvasToolbarItemExtension }
  >();
  readonly overviewKpis = new Map<string, { pluginId: string; ext: OverviewKpiExtension }>();
  readonly editorTokenRules = new Map<string, { pluginId: string; ext: EditorTokenRuleExtension }>();
  readonly docHeaderActions = new Map<string, { pluginId: string; ext: DocHeaderActionExtension }>();
  readonly agentTools = new Map<string, { pluginId: string; ext: AgentToolExtension }>();
  readonly slashCommands = new Map<string, { pluginId: string; ext: AgentSlashCommandExtension }>();
  readonly commands = new Map<string, { pluginId: string; ext: CommandExtension }>();

  // Event listeners
  private nodeSelectListeners = new Set<
    (event: { selectedNodeIds: string[]; focusedNode: NodeSpatialLayout | null }) => void
  >();
  private nodeHoverListeners = new Set<(node: NodeSpatialLayout | null) => void>();
  private territoryClickListeners = new Set<
    (territory: { caseId: string; relPath: string }) => void
  >();
  private cameraDimensionListeners = new Set<(mode: "2d" | "3d") => void>();
  private temporalListeners = new Set<(scrubberTimestamp: string) => void>();
  private graphChangeListeners = new Set<(snapshot: WorkbenchSnapshot) => void>();
  private registryChangeListeners = new Set<() => void>();

  // Filter queries per dynamic sidebar tab
  private sidebarFilterQueries = new Map<string, string>();

  // Multi-plugin spotlight ownership isolation & panel render lifecycle
  private spotlightOwnerPluginId: string | null = null;
  private panelTeardowns = new Map<string, () => void>();
  private lastRenderedPanelSignatures = new Map<string, string>();
  private pluginRegistryVersion = 0;

  // Frame-level / snapshot-level memoization caches for 120fps canvas loop
  private decoratorEvalCacheSig = "";
  private decoratorEvalCache = new Map<string, CanvasNodeDecoratorResult[]>();
  private cardChipEvalCacheSig = "";
  private cardChipEvalCache = new Map<string, CanvasCardActionChipResult[]>();

  // Runtime fault circuit breaker & declarative plugin settings listeners
  private pluginHookErrorCounts = new Map<string, number>();
  private pluginSettingListeners = new Map<string, Set<(key: string, value: unknown) => void>>();
  static readonly MAX_HOOK_ERRORS_BEFORE_CIRCUIT_BREAK = 3;

  constructor(env: PluginHostEnvironment) {
    this.env = env;
    this.loadPersistedStateHeader();
  }

  /** Returns the pluginId that currently owns the canvas spotlight (if any) */
  getSpotlightOwnerPluginId(): string | null {
    return this.spotlightOwnerPluginId;
  }

  /** Reads a typed setting for `pluginId`, falling back to `manifest.settingsSchema` default */
  getPluginSetting<T = unknown>(pluginId: string, key: string, fallback?: T): T {
    const rec = this.plugins.get(pluginId);
    const schemaField = rec?.definition.manifest.settingsSchema?.find((f) => f.key === key);
    const defaultVal = (fallback !== undefined ? fallback : schemaField?.default) as T;
    try {
      if (typeof localStorage !== "undefined") {
        const raw = localStorage.getItem(`keystone_plugin_kv::${pluginId}::setting::${key}`);
        if (raw !== null) {
          return JSON.parse(raw) as T;
        }
      }
    } catch {
      // Ignore storage read errors
    }
    return defaultVal;
  }

  /** Updates a typed setting for `pluginId` (clamping `min`/`max` if defined in schema) and refreshes panels */
  setPluginSetting<T = unknown>(pluginId: string, key: string, value: T): T {
    const rec = this.plugins.get(pluginId);
    const schemaField = rec?.definition.manifest.settingsSchema?.find((f) => f.key === key);
    let normalizedValue: unknown = value;
    if (schemaField?.type === "number") {
      let num = Number(value);
      if (!Number.isFinite(num)) num = Number(schemaField.default) || 0;
      if (typeof schemaField.min === "number") num = Math.max(schemaField.min, num);
      if (typeof schemaField.max === "number") num = Math.min(schemaField.max, num);
      normalizedValue = num;
    } else if (schemaField?.type === "boolean") {
      normalizedValue = Boolean(value);
    } else if (
      schemaField?.type === "select" &&
      schemaField.options &&
      !schemaField.options.some((o) => o.value === String(value))
    ) {
      normalizedValue = schemaField.default;
    }

    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(
          `keystone_plugin_kv::${pluginId}::setting::${key}`,
          JSON.stringify(normalizedValue),
        );
      }
    } catch {
      // Ignore quota errors
    }

    clearRiskAssessmentMemoCache();
    this.pluginRegistryVersion++;
    this.decoratorEvalCache.clear();
    this.cardChipEvalCache.clear();

    const listeners = this.pluginSettingListeners.get(pluginId);
    if (listeners) {
      for (const cb of listeners) {
        try {
          cb(key, normalizedValue);
        } catch (err) {
          console.warn(`[KeystonePluginHost] settings.onChange error in '${pluginId}':`, err);
        }
      }
    }
    this.refreshActiveDynamicPanels(true);
    this.env.onSlotsChanged?.();
    return normalizedValue as T;
  }

  /** Returns all resolved settings for `pluginId` according to its `manifest.settingsSchema` */
  getPluginSettings(pluginId: string): Record<string, unknown> {
    const rec = this.plugins.get(pluginId);
    const out: Record<string, unknown> = {};
    for (const field of rec?.definition.manifest.settingsSchema ?? []) {
      out[field.key] = this.getPluginSetting(pluginId, field.key, field.default);
    }
    return out;
  }

  /** Purges all `keystone_plugin_kv::${pluginId}::*` entries from `localStorage` upon uninstall */
  private purgePluginStorage(pluginId: string): void {
    try {
      if (typeof localStorage === "undefined") return;
      const prefix = `keystone_plugin_kv::${pluginId}::`;
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(prefix)) {
          keysToRemove.push(k);
        }
      }
      for (const k of keysToRemove) {
        localStorage.removeItem(k);
      }
    } catch {
      // Ignore storage errors
    }
  }

  /** Records a runtime hook error and trips the circuit breaker if a plugin faults >= 3 times consecutively */
  private recordPluginHookError(pluginId: string, slotName: string, err: unknown): void {
    const count = (this.pluginHookErrorCounts.get(pluginId) ?? 0) + 1;
    this.pluginHookErrorCounts.set(pluginId, count);
    const msg = err instanceof Error ? err.message : String(err);
    const rec = this.plugins.get(pluginId);
    if (rec && count >= KeystonePluginHost.MAX_HOOK_ERRORS_BEFORE_CIRCUIT_BREAK) {
      rec.error = `[Circuit Breaker] Fault in ${slotName}: ${msg}`;
      if (rec.trustTier !== "builtin") {
        const store = this.activeDisposables.get(pluginId);
        if (store) {
          store.dispose();
          this.activeDisposables.delete(pluginId);
        }
        rec.active = false;
        this.notifyRegistryChanged();
      }
    }
  }

  private runAndClearPanelTeardown(panelKey: string): void {
    const teardown = this.panelTeardowns.get(panelKey);
    if (teardown) {
      this.panelTeardowns.delete(panelKey);
      try {
        teardown();
      } catch (err) {
        console.warn(`[KeystonePluginHost] Panel teardown error for '${panelKey}':`, err);
      }
    }
    this.lastRenderedPanelSignatures.delete(panelKey);
  }

  private invokePanelRenderWithTeardown(
    panelKey: string,
    signature: string,
    renderFn: () => void | (() => void),
  ): void {
    this.runAndClearPanelTeardown(panelKey);
    const cleanup = renderFn();
    if (typeof cleanup === "function") {
      this.panelTeardowns.set(panelKey, cleanup);
    }
    this.lastRenderedPanelSignatures.set(panelKey, signature);
  }

  private loadPersistedStateHeader(): PersistedPluginRegistryState {
    try {
      if (typeof localStorage !== "undefined") {
        const raw = localStorage.getItem(PLUGIN_REGISTRY_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<PersistedPluginRegistryState>;
          this.thirdPartyEnabled = Boolean(parsed.thirdPartyEnabled);
          return {
            thirdPartyEnabled: this.thirdPartyEnabled,
            enabledMap: parsed.enabledMap ?? {},
            installedThirdPartyUrls: Array.isArray(parsed.installedThirdPartyUrls)
              ? parsed.installedThirdPartyUrls
              : [],
          };
        }
      }
    } catch {
      // Ignore storage read errors
    }
    return {
      thirdPartyEnabled: false,
      enabledMap: {},
      installedThirdPartyUrls: [],
    };
  }

  savePersistedState(): void {
    try {
      if (typeof localStorage === "undefined") return;
      const prev = this.loadPersistedStateHeader();
      const enabledMap: Record<string, boolean> = { ...prev.enabledMap };
      const installedThirdPartyUrls: PersistedPluginRegistryState["installedThirdPartyUrls"] = [];

      for (const [id, rec] of this.plugins.entries()) {
        enabledMap[id] = rec.enabled;
        if (rec.trustTier === "third-party" && rec.sourceUrl) {
          const existing = prev.installedThirdPartyUrls.find((item) => item.id === id);
          installedThirdPartyUrls.push({
            id,
            url: rec.sourceUrl,
            name: resolveLocalizedText(rec.definition.manifest.name, "zh"),
            version: rec.definition.manifest.version,
            description: resolveLocalizedText(rec.definition.manifest.description, "zh"),
            author: rec.definition.manifest.author,
            slots: rec.definition.manifest.slots,
            cachedSource: rec.cachedSource ?? existing?.cachedSource,
            installedAt: existing?.installedAt ?? new Date().toISOString().slice(0, 10),
          });
        }
      }

      const payload: PersistedPluginRegistryState = {
        thirdPartyEnabled: this.thirdPartyEnabled,
        enabledMap,
        installedThirdPartyUrls,
      };
      localStorage.setItem(PLUGIN_REGISTRY_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage write errors
    }
  }

  isThirdPartyEnabled(): boolean {
    return this.thirdPartyEnabled;
  }

  async setThirdPartyEnabled(enabled: boolean): Promise<void> {
    this.thirdPartyEnabled = enabled;
    if (!enabled) {
      // Immediately deactivate any active third-party plugins while keeping their records
      for (const [id, rec] of this.plugins.entries()) {
        if (rec.trustTier === "third-party" && rec.active) {
          await this.deactivatePlugin(id);
        }
      }
    } else {
      // Re-activate enabled third-party plugins
      for (const [id, rec] of this.plugins.entries()) {
        if (rec.trustTier === "third-party" && rec.enabled && !rec.active) {
          await this.activatePlugin(id);
        }
      }
    }
    this.savePersistedState();
    this.notifyRegistryChanged();
  }

  getInstalledPlugins(): InstalledPluginRecord[] {
    return Array.from(this.plugins.values());
  }

  getPlugin(pluginId: string): InstalledPluginRecord | undefined {
    return this.plugins.get(pluginId);
  }

  onRegistryChange(cb: () => void): Disposable {
    this.registryChangeListeners.add(cb);
    return {
      dispose: () => {
        this.registryChangeListeners.delete(cb);
      },
    };
  }

  private notifyRegistryChanged(): void {
    this.pluginRegistryVersion++;
    this.decoratorEvalCache.clear();
    this.cardChipEvalCache.clear();
    this.syncDynamicDomSlots();
    this.refreshActiveDynamicPanels(true);
    this.env.onSlotsChanged?.();
    for (const cb of this.registryChangeListeners) {
      try {
        cb();
      } catch (err) {
        console.warn("[KeystonePluginHost] registry listener error:", err);
      }
    }
  }

  /** Returns the current monotonic registry version counter */
  getRegistryVersion(): number {
    return this.pluginRegistryVersion;
  }

  /** Registers a builtin/official core plugin definition synchronously when `activate` is synchronous */
  registerBuiltinPlugin(
    def: KeystonePluginDefinition,
    options?: { silent?: boolean },
  ): InstalledPluginRecord {
    const id = def.manifest.id;
    const persisted = this.loadPersistedStateHeader();
    const trustTier: PluginTrustTier =
      def.manifest.trustTier ?? (id.startsWith("builtin.") ? "builtin" : "official");
    const defaultEnabled =
      trustTier === "builtin" ? true : (def.manifest.defaultEnabled ?? true);
    const enabled =
      trustTier === "builtin" ? true : (persisted.enabledMap[id] ?? defaultEnabled);

    const prevRecord = this.plugins.get(id);
    if (prevRecord) {
      const prevStore = this.activeDisposables.get(id);
      if (prevStore) {
        prevStore.dispose();
        this.activeDisposables.delete(id);
      }
      try {
        void prevRecord.definition.deactivate?.();
      } catch {
        // Ignore deactivation errors
      }
      prevRecord.active = false;
    }

    const record: InstalledPluginRecord = {
      definition: def,
      enabled,
      active: false,
      trustTier,
      sourceUrl: def.manifest.sourceUrl,
      error: null,
    };
    this.plugins.set(id, record);

    const canActivate =
      enabled && (trustTier !== "third-party" || this.thirdPartyEnabled);
    if (canActivate) {
      const store = new DisposableStore();
      this.activeDisposables.set(id, store);
      const ctx = this.createPluginContext(def.manifest, store);
      try {
        const res = def.activate(ctx);
        if (res && typeof (res as Promise<void>).then === "function") {
          (res as Promise<void>)
            .then(() => {
              record.active = true;
              this.savePersistedState();
              this.notifyRegistryChanged();
            })
            .catch((err) => {
              record.error = err instanceof Error ? err.message : String(err);
              record.active = false;
              store.dispose();
              this.activeDisposables.delete(id);
              this.notifyRegistryChanged();
            });
        } else {
          record.active = true;
        }
      } catch (err) {
        record.error = err instanceof Error ? err.message : String(err);
        record.active = false;
        store.dispose();
        this.activeDisposables.delete(id);
      }
    }

    if (!options?.silent) {
      this.savePersistedState();
      this.notifyRegistryChanged();
    }
    return record;
  }

  /** Batch-registers multiple builtin/official plugins and notifies the host once */
  registerBuiltinPlugins(defs: KeystonePluginDefinition[]): void {
    for (const def of defs) {
      this.registerBuiltinPlugin(def, { silent: true });
    }
    this.savePersistedState();
    this.notifyRegistryChanged();
  }

  /** Gets active dynamic editor token rules across all registered and enabled plugins */
  getDynamicEditorTokenRules(): EditorTokenRuleExtension[] {
    return Array.from(this.editorTokenRules.values()).map((entry) => entry.ext);
  }

  /** Registers a plugin definition in the host and activates it if enabled */
  async registerPlugin(
    definition: KeystonePluginDefinition,
    options?: {
      trustTier?: PluginTrustTier;
      sourceUrl?: string;
      cachedSource?: string;
      forceEnable?: boolean;
    },
  ): Promise<InstalledPluginRecord> {
    const id = definition.manifest.id;
    const persisted = this.loadPersistedStateHeader();
    const trustTier: PluginTrustTier =
      options?.trustTier ?? definition.manifest.trustTier ?? "official";

    // Built-in core plugins are always enabled; others check persisted state or `defaultEnabled`
    const defaultEnabled =
      trustTier === "builtin" ? true : (definition.manifest.defaultEnabled ?? true);
    const enabled =
      options?.forceEnable !== undefined
        ? options.forceEnable
        : trustTier === "builtin"
          ? true
          : (persisted.enabledMap[id] ?? defaultEnabled);

    const prevRecord = this.plugins.get(id);
    if (prevRecord) {
      await this.deactivatePlugin(id);
    }

    const existingUrlMeta = persisted.installedThirdPartyUrls.find((item) => item.id === id);
    const record: InstalledPluginRecord = {
      definition,
      enabled,
      active: false,
      trustTier,
      sourceUrl: options?.sourceUrl ?? definition.manifest.sourceUrl,
      cachedSource: options?.cachedSource ?? prevRecord?.cachedSource ?? existingUrlMeta?.cachedSource,
      error: null,
    };
    this.plugins.set(id, record);

    const canActivate =
      enabled && (trustTier !== "third-party" || this.thirdPartyEnabled);
    if (canActivate) {
      await this.activatePlugin(id);
    }

    this.savePersistedState();
    this.notifyRegistryChanged();
    return record;
  }

  async setPluginEnabled(pluginId: string, enabled: boolean): Promise<boolean> {
    const rec = this.plugins.get(pluginId);
    if (!rec) return false;
    if (rec.trustTier === "builtin" && !enabled) {
      // Core built-in plugins stay enabled to preserve workbench integrity
      return false;
    }
    rec.enabled = enabled;
    if (enabled) {
      if (rec.trustTier === "third-party" && !this.thirdPartyEnabled) {
        rec.error =
          this.env.getLang() === "zh"
            ? "请先开启「允许第三方插件」总开关"
            : "Enable 'Allow Third-Party Plugins' first";
        this.savePersistedState();
        this.notifyRegistryChanged();
        return false;
      }
      await this.activatePlugin(pluginId);
    } else {
      await this.deactivatePlugin(pluginId);
    }
    this.savePersistedState();
    this.notifyRegistryChanged();
    return true;
  }

  async reloadPlugin(pluginId: string): Promise<boolean> {
    const rec = this.plugins.get(pluginId);
    if (!rec) return false;
    if (rec.trustTier === "third-party" && rec.sourceUrl) {
      try {
        await this.loadPluginFromUrl(rec.sourceUrl, {
          forceEnable: rec.enabled,
          cachedSource: rec.cachedSource,
        });
        return true;
      } catch (err) {
        rec.error = err instanceof Error ? err.message : String(err);
        this.notifyRegistryChanged();
        return false;
      }
    }
    await this.deactivatePlugin(pluginId);
    if (rec.enabled) {
      await this.activatePlugin(pluginId);
    }
    this.notifyRegistryChanged();
    return !rec.error;
  }

  async uninstallPlugin(pluginId: string): Promise<boolean> {
    const rec = this.plugins.get(pluginId);
    if (!rec || rec.trustTier === "builtin") return false;
    await this.deactivatePlugin(pluginId);
    this.plugins.delete(pluginId);
    this.pluginHookErrorCounts.delete(pluginId);
    this.pluginSettingListeners.delete(pluginId);
    this.purgePluginStorage(pluginId);

    // Also remove from persisted third-party list
    try {
      if (typeof localStorage !== "undefined") {
        const state = this.loadPersistedStateHeader();
        state.installedThirdPartyUrls = state.installedThirdPartyUrls.filter(
          (item) => item.id !== pluginId,
        );
        delete state.enabledMap[pluginId];
        localStorage.setItem(PLUGIN_REGISTRY_STORAGE_KEY, JSON.stringify(state));
      }
    } catch {
      // Ignore storage errors
    }

    this.notifyRegistryChanged();
    return true;
  }

  private async activatePlugin(pluginId: string): Promise<void> {
    const rec = this.plugins.get(pluginId);
    if (!rec || rec.active) return;

    const store = new DisposableStore();
    this.activeDisposables.set(pluginId, store);

    const ctx = this.createPluginContext(rec.definition.manifest, store);
    try {
      rec.error = null;
      await rec.definition.activate(ctx);
      rec.active = true;
    } catch (err) {
      rec.error = err instanceof Error ? err.message : String(err);
      rec.active = false;
      store.dispose();
      this.activeDisposables.delete(pluginId);
      console.error(`[KeystonePluginHost] Failed to activate plugin '${pluginId}':`, err);
    }
  }

  private async deactivatePlugin(pluginId: string): Promise<void> {
    const rec = this.plugins.get(pluginId);
    if (!rec) return;

    // Only clear canvas spotlight if this specific plugin was the owner holding it
    if (this.spotlightOwnerPluginId === pluginId) {
      this.spotlightOwnerPluginId = null;
      this.env.setSpotlight(null);
    }

    const store = this.activeDisposables.get(pluginId);
    if (store) {
      store.dispose();
      this.activeDisposables.delete(pluginId);
    }
    try {
      await rec.definition.deactivate?.();
    } catch (err) {
      console.warn(`[KeystonePluginHost] Error during deactivate of '${pluginId}':`, err);
    }
    rec.active = false;
  }

  private createPluginContext(
    manifest: KeystonePluginManifest,
    store: DisposableStore,
  ): PluginContext {
    const pluginId = manifest.id;
    const host = this;

    const canvasBridge: CanvasBridge = {
      getSelectedNodeIds: () => host.env.getSelectedNodeIds(),
      getHoveredNodeId: () => host.env.getHoveredNodeId(),
      getViewportState: () => host.env.getViewportState(),
      focusNode: (nodeId, options) => host.env.focusNode(nodeId, options),
      focusTerritory: (caseId) => host.env.focusTerritory(caseId),
      selectNodes: (nodeIds, options) => host.env.selectNodes(nodeIds, options),
      pulseNodes: (nodeIds, colorHex) => host.env.pulseNodes(nodeIds, colorHex),
      setSpotlight: (nodeIds) => {
        if (!nodeIds) {
          if (host.spotlightOwnerPluginId === null || host.spotlightOwnerPluginId === pluginId) {
            host.spotlightOwnerPluginId = null;
            host.env.setSpotlight(null);
          }
          return;
        }
        const cleanSet = new Set<string>();
        for (const id of nodeIds) {
          cleanSet.add(id.replace(/^#/, ""));
        }
        host.spotlightOwnerPluginId = pluginId;
        host.env.setSpotlight(cleanSet);
      },
      getSpotlight: () => host.env.getSpotlight(),
      isSpotlightOwner: () =>
        host.spotlightOwnerPluginId === pluginId && host.env.getSpotlight() !== null,
      setViewportDimension: (mode) => host.env.setViewportDimension(mode),
      setLayoutAlgorithm: (algoId) => host.env.setLayoutAlgorithm(algoId),
      onNodeSelect: (cb) => {
        host.nodeSelectListeners.add(cb);
        return store.addFn(() => host.nodeSelectListeners.delete(cb));
      },
      onNodeHover: (cb) => {
        host.nodeHoverListeners.add(cb);
        return store.addFn(() => host.nodeHoverListeners.delete(cb));
      },
      onTerritoryClick: (cb) => {
        host.territoryClickListeners.add(cb);
        return store.addFn(() => host.territoryClickListeners.delete(cb));
      },
      onCameraDimensionChange: (cb) => {
        host.cameraDimensionListeners.add(cb);
        return store.addFn(() => host.cameraDimensionListeners.delete(cb));
      },
      onTemporalChange: (cb) => {
        host.temporalListeners.add(cb);
        return store.addFn(() => host.temporalListeners.delete(cb));
      },
      onGraphChange: (cb) => {
        host.graphChangeListeners.add(cb);
        return store.addFn(() => host.graphChangeListeners.delete(cb));
      },
    };

    const editorBridge: EditorBridge = {
      getActiveFile: () => {
        const snap = host.env.getSnapshot();
        return {
          relPath: snap.active_file_path ?? "",
          content: host.getActiveFileLiveContent(snap),
        };
      },
      openFile: (relPath, options) => host.env.openFile(relPath, options),
      scrollToNode: (nodeId) => host.env.scrollToNode(nodeId),
      replaceActiveFileBody: (newBodyOrFullMarkdown) => {
        if (
          manifest.trustTier === "third-party" &&
          !manifest.slots.some(
            (s) =>
              s === "editor.headerAction" ||
              s === "command" ||
              s === "agent.tool" ||
              s === "agent.slashCommand",
          )
        ) {
          throw new Error(
            `[Capability Denied] Third-party plugin '${pluginId}' cannot mutate active file without declaring 'editor.headerAction', 'command', or 'agent.tool' in manifest.slots`,
          );
        }
        return host.env.replaceActiveFileBody
          ? host.env.replaceActiveFileBody(newBodyOrFullMarkdown)
          : false;
      },
      insertTextAtCursor: (text) => {
        if (
          manifest.trustTier === "third-party" &&
          !manifest.slots.some(
            (s) =>
              s === "editor.headerAction" ||
              s === "command" ||
              s === "agent.tool" ||
              s === "agent.slashCommand",
          )
        ) {
          throw new Error(
            `[Capability Denied] Third-party plugin '${pluginId}' cannot insert text without declaring 'editor.headerAction', 'command', or 'agent.tool' in manifest.slots`,
          );
        }
        return host.env.insertTextAtCursor ? host.env.insertTextAtCursor(text) : false;
      },
    };

    const agentBridge: AgentBridge = {
      openCopilotWithPrompt: (prompt) => host.env.openCopilotWithPrompt(prompt),
    };

    const vaultBridge: VaultBridge = {
      getNode: (nodeId) => {
        const clean = nodeId.replace(/^#/, "");
        const nodes = host.env.getSnapshot().scene?.nodes ?? [];
        return nodes.find((n) => n.node_id.replace(/^#/, "") === clean) ?? null;
      },
      getNodes: (filter) => {
        let nodes = host.env.getSnapshot().scene?.nodes ?? [];
        if (filter?.status) {
          nodes = nodes.filter((n) => n.status === filter.status);
        }
        if (filter?.caseId) {
          nodes = nodes.filter((n) => n.case_id === filter.caseId);
        }
        if (filter?.branchId) {
          nodes = nodes.filter((n) => (n.branch_id ?? "main") === filter.branchId);
        }
        return [...nodes];
      },
      getEdges: (nodeId) => {
        const edges = host.env.getSnapshot().scene?.edges ?? [];
        if (!nodeId) return [...edges];
        const clean = nodeId.replace(/^#/, "");
        return edges.filter(
          (e) =>
            e.source_id.replace(/^#/, "") === clean || e.target_id.replace(/^#/, "") === clean,
        );
      },
      getUpstreamIds: (nodeId) => {
        const clean = nodeId.replace(/^#/, "");
        const edges = host.env.getSnapshot().scene?.edges ?? [];
        const parents: string[] = [];
        for (const e of edges) {
          if (e.target_id.replace(/^#/, "") === clean) {
            const src = e.source_id.replace(/^#/, "");
            if (!parents.includes(src)) parents.push(src);
          }
        }
        return parents;
      },
      getDownstreamIds: (nodeId) => {
        const clean = nodeId.replace(/^#/, "");
        const snap = host.env.getSnapshot();
        const assessment = evaluateSceneRiskAssessments(snap, host.env.getLang()).get(clean);
        if (assessment) return [...assessment.downstreamIds];
        return [];
      },
      searchNodes: (query) => {
        const q = query.trim().toLowerCase();
        const nodes = host.env.getSnapshot().scene?.nodes ?? [];
        if (!q) return [...nodes];
        return nodes.filter(
          (n) =>
            n.node_id.toLowerCase().includes(q) ||
            n.content.toLowerCase().includes(q) ||
            n.track.toLowerCase().includes(q) ||
            (n.sources ?? []).some((src: string) => src.toLowerCase().includes(q)),
        );
      },
      listFiles: (kind) => {
        const files = host.env.getSnapshot().vault_files ?? [];
        if (!kind) return [...files];
        return files.filter((f) => f.kind === kind);
      },
      getRiskAssessment: (nodeId) => {
        const clean = nodeId.replace(/^#/, "");
        const snap = host.env.getSnapshot();
        return evaluateSceneRiskAssessments(snap, host.env.getLang()).get(clean) ?? null;
      },
    };

    const uiFactory: UiPrimitiveFactory = {
      showToast: (message, badge) => host.env.showToast(message, badge),
      openModal: (options) => host.openPluginCustomModal(pluginId, options),
      activateSidebarTab: (tabId) => host.env.activateSidebarTab(tabId),
      activateBottomDockTab: (tabId, expandLayer2) =>
        host.env.activateBottomDockTab(tabId, expandLayer2),
      activateRightDrawerTab: (tabId, expandMode) =>
        host.env.activateRightDrawerTab(tabId, expandMode),
      refreshPanels: () => host.refreshActiveDynamicPanels(true),
      renderIcon: (icon) => resolvePluginIconSvg(icon),
      primitives: {
        renderBadgeHtml: renderShadcnBadgeHtml,
        renderButtonHtml: renderShadcnButtonHtml,
        renderCardHtml: renderShadcnCardHtml,
        renderInputHtml: renderShadcnInputHtml,
        renderSwitchHtml: renderShadcnSwitchHtml,
      },
    };

    const storagePrefix = `keystone_plugin_kv::${pluginId}::`;
    const scopedStorage: PluginScopedStorage = {
      get<T>(key: string, fallback: T): T {
        try {
          if (typeof localStorage === "undefined") return fallback;
          const raw = localStorage.getItem(storagePrefix + key);
          return raw !== null ? (JSON.parse(raw) as T) : fallback;
        } catch {
          return fallback;
        }
      },
      set<T>(key: string, value: T): void {
        try {
          if (typeof localStorage !== "undefined") {
            localStorage.setItem(storagePrefix + key, JSON.stringify(value));
          }
        } catch {
          // Ignore quota errors
        }
      },
      remove(key: string): void {
        try {
          if (typeof localStorage !== "undefined") {
            localStorage.removeItem(storagePrefix + key);
          }
        } catch {
          // Ignore errors
        }
      },
    };

    const settingsBridge: PluginSettingsBridge = {
      get: <T = unknown>(key: string, fallback?: T): T =>
        host.getPluginSetting<T>(pluginId, key, fallback),
      set: <T = unknown>(key: string, value: T): void => {
        host.setPluginSetting<T>(pluginId, key, value);
      },
      getAll: () => host.getPluginSettings(pluginId),
      onChange: (cb) => {
        let set = host.pluginSettingListeners.get(pluginId);
        if (!set) {
          set = new Set();
          host.pluginSettingListeners.set(pluginId, set);
        }
        set.add(cb);
        return store.addFn(() => {
          host.pluginSettingListeners.get(pluginId)?.delete(cb);
        });
      },
    };

    const isBuiltinPlugin =
      manifest.trustTier === "builtin" || pluginId.startsWith("builtin.");

    const assertSlotCapabilityAndOwnership = <T>(
      slot: PluginSlotKind,
      map: Map<string, { pluginId: string; ext: T }>,
      key: string,
      checkProtectedStaticId = false,
    ): void => {
      if (manifest.trustTier === "third-party" && !manifest.slots.includes(slot)) {
        throw new Error(
          `[Capability Denied] Third-party plugin '${pluginId}' attempted to register undeclared slot '${slot}'`,
        );
      }
      if (checkProtectedStaticId && !isBuiltinPlugin && BUILTIN_STATIC_SLOT_IDS.has(key)) {
        throw new Error(
          `[Protected Slot ID] Plugin '${pluginId}' cannot overwrite core workbench slot '${key}'`,
        );
      }
      const existing = map.get(key);
      if (existing && existing.pluginId !== pluginId) {
        throw new Error(
          `[Slot ID Collision] '${key}' in '${slot}' is already registered by active plugin '${existing.pluginId}'`,
        );
      }
    };

    return {
      pluginId,
      manifest,
      subscriptions: store,
      canvas: canvasBridge,
      editor: editorBridge,
      agent: agentBridge,
      vault: vaultBridge,
      ui: uiFactory,
      storage: scopedStorage,
      settings: settingsBridge,
      getSnapshot: () => host.env.getSnapshot(),
      getLang: () => host.env.getLang(),

      registerSidebarTab: (ext) => {
        assertSlotCapabilityAndOwnership("sidebar.tab", host.sidebarTabs, ext.id, true);
        host.sidebarTabs.set(ext.id, { pluginId, ext });
        return store.addFn(() => {
          if (host.sidebarTabs.get(ext.id)?.pluginId === pluginId) {
            host.sidebarTabs.delete(ext.id);
            host.unmountDynamicSidebarTabDom(ext.id);
          }
        });
      },
      registerSidebarHeaderAction: (ext) => {
        assertSlotCapabilityAndOwnership(
          "sidebar.headerAction",
          host.sidebarHeaderActions,
          ext.id,
        );
        host.sidebarHeaderActions.set(ext.id, { pluginId, ext });
        return store.addFn(() => {
          if (host.sidebarHeaderActions.get(ext.id)?.pluginId === pluginId) {
            host.sidebarHeaderActions.delete(ext.id);
          }
        });
      },
      registerBottomDockTab: (ext) => {
        assertSlotCapabilityAndOwnership("bottomDock.tab", host.bottomDockTabs, ext.id, true);
        host.bottomDockTabs.set(ext.id, { pluginId, ext });
        return store.addFn(() => {
          if (host.bottomDockTabs.get(ext.id)?.pluginId === pluginId) {
            host.bottomDockTabs.delete(ext.id);
            host.unmountDynamicBottomDockTabDom(ext.id);
          }
        });
      },
      registerRightDrawerTab: (ext) => {
        assertSlotCapabilityAndOwnership("rightDrawer.tab", host.rightDrawerTabs, ext.id, true);
        host.rightDrawerTabs.set(ext.id, { pluginId, ext });
        return store.addFn(() => {
          if (host.rightDrawerTabs.get(ext.id)?.pluginId === pluginId) {
            host.rightDrawerTabs.delete(ext.id);
            host.unmountDynamicRightDrawerTabDom(ext.id);
          }
        });
      },
      registerCanvasDecorator: (ext) => {
        assertSlotCapabilityAndOwnership("canvas.decorator", host.canvasDecorators, ext.id);
        host.canvasDecorators.set(ext.id, { pluginId, ext });
        return store.addFn(() => {
          if (host.canvasDecorators.get(ext.id)?.pluginId === pluginId) {
            host.canvasDecorators.delete(ext.id);
          }
        });
      },
      registerCardActionChip: (ext) => {
        assertSlotCapabilityAndOwnership("canvas.cardChip", host.cardActionChips, ext.id);
        host.cardActionChips.set(ext.id, { pluginId, ext });
        return store.addFn(() => {
          if (host.cardActionChips.get(ext.id)?.pluginId === pluginId) {
            host.cardActionChips.delete(ext.id);
          }
        });
      },
      registerCanvasOverlay: (ext) => {
        assertSlotCapabilityAndOwnership("canvas.overlay", host.canvasOverlays, ext.id);
        host.canvasOverlays.set(ext.id, { pluginId, ext });
        return store.addFn(() => {
          if (host.canvasOverlays.get(ext.id)?.pluginId === pluginId) {
            host.canvasOverlays.delete(ext.id);
          }
        });
      },
      registerLayoutAlgorithm: (ext) => {
        assertSlotCapabilityAndOwnership("canvas.layout", host.layoutAlgorithms, ext.id);
        host.layoutAlgorithms.set(ext.id, { pluginId, ext });
        return store.addFn(() => {
          if (host.layoutAlgorithms.get(ext.id)?.pluginId === pluginId) {
            host.layoutAlgorithms.delete(ext.id);
          }
        });
      },
      registerCanvasToolbarItem: (ext) => {
        assertSlotCapabilityAndOwnership("canvas.toolbar", host.canvasToolbarItems, ext.id);
        host.canvasToolbarItems.set(ext.id, { pluginId, ext });
        return store.addFn(() => {
          if (host.canvasToolbarItems.get(ext.id)?.pluginId === pluginId) {
            host.canvasToolbarItems.delete(ext.id);
          }
        });
      },
      registerOverviewKpi: (ext) => {
        assertSlotCapabilityAndOwnership("overview.kpi", host.overviewKpis, ext.id);
        host.overviewKpis.set(ext.id, { pluginId, ext });
        return store.addFn(() => {
          if (host.overviewKpis.get(ext.id)?.pluginId === pluginId) {
            host.overviewKpis.delete(ext.id);
          }
        });
      },
      registerEditorTokenRule: (ext) => {
        assertSlotCapabilityAndOwnership("editor.tokenRule", host.editorTokenRules, ext.id);
        host.editorTokenRules.set(ext.id, { pluginId, ext });
        return store.addFn(() => {
          if (host.editorTokenRules.get(ext.id)?.pluginId === pluginId) {
            host.editorTokenRules.delete(ext.id);
          }
        });
      },
      registerDocHeaderAction: (ext) => {
        assertSlotCapabilityAndOwnership("editor.headerAction", host.docHeaderActions, ext.id);
        host.docHeaderActions.set(ext.id, { pluginId, ext });
        return store.addFn(() => {
          if (host.docHeaderActions.get(ext.id)?.pluginId === pluginId) {
            host.docHeaderActions.delete(ext.id);
          }
        });
      },
      registerAgentTool: (ext) => {
        assertSlotCapabilityAndOwnership("agent.tool", host.agentTools, ext.name);
        host.agentTools.set(ext.name, { pluginId, ext });
        return store.addFn(() => {
          if (host.agentTools.get(ext.name)?.pluginId === pluginId) {
            host.agentTools.delete(ext.name);
          }
        });
      },
      registerSlashCommand: (ext) => {
        const cleanCmd = ext.command.startsWith("/") ? ext.command : `/${ext.command}`;
        assertSlotCapabilityAndOwnership("agent.slashCommand", host.slashCommands, cleanCmd);
        host.slashCommands.set(cleanCmd, { pluginId, ext: { ...ext, command: cleanCmd } });
        return store.addFn(() => {
          if (host.slashCommands.get(cleanCmd)?.pluginId === pluginId) {
            host.slashCommands.delete(cleanCmd);
          }
        });
      },
      registerCommand: (ext) => {
        assertSlotCapabilityAndOwnership("command", host.commands, ext.id);
        host.commands.set(ext.id, { pluginId, ext });
        return store.addFn(() => {
          if (host.commands.get(ext.id)?.pluginId === pluginId) {
            host.commands.delete(ext.id);
          }
        });
      },
    };
  }

  // ============================================================================
  // 5. Event Dispatchers (Called by `browserEntry.ts`)
  // ============================================================================

  emitNodeSelect(selectedIds: string[], focusedNode: NodeSpatialLayout | null): void {
    const payload = { selectedNodeIds: selectedIds, focusedNode };
    for (const cb of this.nodeSelectListeners) {
      try {
        cb(payload);
      } catch (err) {
        console.warn("[KeystonePluginHost] onNodeSelect listener error:", err);
      }
    }
  }

  emitNodeHover(node: NodeSpatialLayout | null): void {
    for (const cb of this.nodeHoverListeners) {
      try {
        cb(node);
      } catch (err) {
        console.warn("[KeystonePluginHost] onNodeHover listener error:", err);
      }
    }
  }

  emitTerritoryClick(territory: { caseId: string; relPath: string }): void {
    for (const cb of this.territoryClickListeners) {
      try {
        cb(territory);
      } catch (err) {
        console.warn("[KeystonePluginHost] onTerritoryClick listener error:", err);
      }
    }
  }

  emitCameraDimensionChange(mode: "2d" | "3d"): void {
    for (const cb of this.cameraDimensionListeners) {
      try {
        cb(mode);
      } catch (err) {
        console.warn("[KeystonePluginHost] onCameraDimensionChange listener error:", err);
      }
    }
  }

  emitTemporalChange(scrubberTimestamp: string): void {
    for (const cb of this.temporalListeners) {
      try {
        cb(scrubberTimestamp);
      } catch (err) {
        console.warn("[KeystonePluginHost] onTemporalChange listener error:", err);
      }
    }
  }

  emitGraphChange(snapshot: WorkbenchSnapshot): void {
    for (const cb of this.graphChangeListeners) {
      try {
        cb(snapshot);
      } catch (err) {
        console.warn("[KeystonePluginHost] onGraphChange listener error:", err);
      }
    }
    this.refreshActiveDynamicPanels();
  }

  // ============================================================================
  // 6. Canvas Decorator, Card Action Chip, Overview KPI, Layout & Agent Tool Evaluation
  // ============================================================================

  evaluateNodeDecorators(node: NodeSpatialLayout): CanvasNodeDecoratorResult[] {
    if (this.canvasDecorators.size === 0) return [];
    const snap = this.env.getSnapshot();
    const lang = this.env.getLang();
    const sig = `${this.pluginRegistryVersion}|${computeSnapshotCacheSignature(snap, lang)}`;
    if (this.decoratorEvalCacheSig !== sig) {
      this.decoratorEvalCacheSig = sig;
      this.decoratorEvalCache.clear();
    }
    const cacheKey = `${node.node_id}|${node.branch_id ?? "main"}|${node.status}`;
    const cached = this.decoratorEvalCache.get(cacheKey);
    if (cached) return cached;

    const results: CanvasNodeDecoratorResult[] = [];
    for (const { pluginId, ext } of Array.from(this.canvasDecorators.values())) {
      try {
        const res = ext.evaluate(node, snap, lang);
        this.pluginHookErrorCounts.delete(pluginId);
        if (res) results.push(res);
      } catch (err) {
        this.recordPluginHookError(pluginId, "canvas.decorator", err);
      }
    }
    this.decoratorEvalCache.set(cacheKey, results);
    return results;
  }

  evaluateCardActionChips(node: NodeSpatialLayout): CanvasCardActionChipResult[] {
    if (this.cardActionChips.size === 0) return [];
    const snap = this.env.getSnapshot();
    const lang = this.env.getLang();
    const sig = `${this.pluginRegistryVersion}|${computeSnapshotCacheSignature(snap, lang)}`;
    if (this.cardChipEvalCacheSig !== sig) {
      this.cardChipEvalCacheSig = sig;
      this.cardChipEvalCache.clear();
    }
    const cacheKey = `${node.node_id}|${node.branch_id ?? "main"}|${node.status}`;
    const cached = this.cardChipEvalCache.get(cacheKey);
    if (cached) return cached;

    const results: CanvasCardActionChipResult[] = [];
    for (const { pluginId, ext } of Array.from(this.cardActionChips.values())) {
      try {
        const res = ext.evaluate(node, snap, lang);
        this.pluginHookErrorCounts.delete(pluginId);
        if (res) results.push(res);
      } catch (err) {
        this.recordPluginHookError(pluginId, "canvas.cardChip", err);
      }
    }
    this.cardChipEvalCache.set(cacheKey, results);
    return results;
  }

  evaluateOverviewKpis(): Array<{
    id: string;
    label: string;
    value: string;
    subtext?: string;
    tone: "default" | "active" | "warning" | "danger";
    onClick?: () => void;
  }> {
    if (this.overviewKpis.size === 0) return [];
    const snap = this.env.getSnapshot();
    const lang = this.env.getLang();
    const results: Array<{
      id: string;
      label: string;
      value: string;
      subtext?: string;
      tone: "default" | "active" | "warning" | "danger";
      onClick?: () => void;
    }> = [];
    for (const { pluginId, ext } of Array.from(this.overviewKpis.values())) {
      try {
        const evaluated = ext.evaluate(snap, lang);
        this.pluginHookErrorCounts.delete(pluginId);
        if (evaluated) {
          results.push({
            id: ext.id,
            label: resolveLocalizedText(ext.label, lang),
            value: evaluated.value,
            subtext: evaluated.subtext,
            tone: evaluated.tone ?? "default",
            onClick: evaluated.onClick,
          });
        }
      } catch (err) {
        this.recordPluginHookError(pluginId, "overview.kpi", err);
      }
    }
    return results;
  }

  evaluateLayoutOffsets(
    algoId: string,
    params: { nodes: NodeSpatialLayout[]; edges: SceneEdge[]; mode: "2d" | "3d" },
  ): Map<string, { dx: number; dy: number }> | null {
    const entry = this.layoutAlgorithms.get(algoId);
    if (!entry) return null;
    try {
      const res = entry.ext.computeNodeOffsets(params);
      this.pluginHookErrorCounts.delete(entry.pluginId);
      return res;
    } catch (err) {
      this.recordPluginHookError(entry.pluginId, "canvas.layout", err);
      return null;
    }
  }

  async executeAgentTool(
    toolName: string,
    params: Record<string, unknown> = {},
  ): Promise<{ executed: boolean; output: unknown }> {
    const entry = this.agentTools.get(toolName);
    if (!entry) return { executed: false, output: null };
    const snap = this.env.getSnapshot();
    const out = await entry.ext.execute(params, snap);
    return { executed: true, output: out };
  }

  executeCommand(commandId: string): boolean {
    const entry = this.commands.get(commandId);
    if (!entry) return false;
    try {
      entry.ext.run();
      return true;
    } catch (err) {
      console.warn(`[KeystonePluginHost] Error running command '${commandId}':`, err);
      return false;
    }
  }

  matchAndExecuteShortcut(ev: {
    key: string;
    code?: string;
    metaKey?: boolean;
    ctrlKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
  }): boolean {
    const normalizeShortcut = (raw: string): string => {
      const parts = raw
        .toLowerCase()
        .split("+")
        .map((p) => p.trim())
        .filter(Boolean);
      const mods: string[] = [];
      let mainKey = "";
      for (const p of parts) {
        if (p === "cmd" || p === "meta" || p === "ctrl" || p === "mod") {
          if (!mods.includes("mod")) mods.push("mod");
        } else if (p === "alt" || p === "opt" || p === "option") {
          if (!mods.includes("alt")) mods.push("alt");
        } else if (p === "shift") {
          if (!mods.includes("shift")) mods.push("shift");
        } else {
          mainKey = p;
        }
      }
      mods.sort();
      return [...mods, mainKey].join("+");
    };

    const normalizeCodeToKey = (code?: string): string => {
      if (!code) return "";
      if (/^Key[A-Z]$/i.test(code)) return code.slice(3).toLowerCase();
      if (/^Digit[0-9]$/i.test(code)) return code.slice(5);
      const codeMap: Record<string, string> = {
        Backslash: "\\",
        Slash: "/",
        Period: ".",
        Comma: ",",
        Minus: "-",
        Equal: "=",
        BracketLeft: "[",
        BracketRight: "]",
        Semicolon: ";",
        Quote: "'",
        Backquote: "`",
        Space: "space",
        Enter: "enter",
        Escape: "escape",
      };
      return codeMap[code] ?? "";
    };

    const evMods: string[] = [];
    if (ev.metaKey || ev.ctrlKey) evMods.push("mod");
    if (ev.altKey) evMods.push("alt");
    if (ev.shiftKey) evMods.push("shift");
    evMods.sort();

    const candidateKeys = new Set<string>();
    const rawKey = (ev.key || "").toLowerCase();
    if (rawKey) candidateKeys.add(rawKey);
    const codeKey = normalizeCodeToKey(ev.code);
    if (codeKey) candidateKeys.add(codeKey);

    const evSigs = new Set<string>();
    for (const k of candidateKeys) {
      evSigs.add([...evMods, k].join("+"));
    }

    for (const { ext } of this.commands.values()) {
      if (ext.shortcut && evSigs.has(normalizeShortcut(ext.shortcut))) {
        try {
          ext.run();
          return true;
        } catch (err) {
          console.warn(`[KeystonePluginHost] Error running shortcut command '${ext.id}':`, err);
          return false;
        }
      }
    }
    for (const { ext } of this.rightDrawerTabs.values()) {
      if (ext.shortcut && evSigs.has(normalizeShortcut(ext.shortcut))) {
        this.env.activateRightDrawerTab(ext.id);
        return true;
      }
    }
    return false;
  }

  drawCanvasOverlays(layer: "under-nodes" | "over-nodes", params: CanvasOverlayDrawParams): void {
    if (this.canvasOverlays.size === 0) return;
    for (const { pluginId, ext } of Array.from(this.canvasOverlays.values())) {
      if (ext.layer !== layer) continue;
      try {
        params.ctx.save();
        ext.draw(params);
        params.ctx.restore();
        this.pluginHookErrorCounts.delete(pluginId);
      } catch (err) {
        params.ctx.restore();
        this.recordPluginHookError(pluginId, "canvas.overlay", err);
      }
    }
  }

  // ============================================================================
  // 7. Dynamic DOM Slot Synchronization (Left Sidebar, Bottom Dock, Right Drawer, Toolbar)
  // ============================================================================

  private computeDynamicPanelRenderSignature(snap: WorkbenchSnapshot, lang: "zh" | "en"): string {
    const selectedSig = this.env.getSelectedNodeIds().join(",");
    return `${this.pluginRegistryVersion}|${computeSnapshotCacheSignature(snap, lang)}|sel:${selectedSig}`;
  }

  syncDynamicDomSlots(): void {
    if (typeof document === "undefined") return;
    const lang = this.env.getLang();
    const snap = this.env.getSnapshot();

    this.syncSidebarDomSlots(lang, snap);
    this.syncSidebarHeaderActionsDomSlots(lang);
    this.syncBottomDockDomSlots(lang, snap);
    this.syncRightDrawerDomSlots(lang, snap);
    this.syncDocHeaderActionsDomSlots(lang);
    this.syncCanvasToolbarDomSlots(lang);
    this.syncCanvasLayoutDomSlots(lang);
  }

  refreshActiveDynamicPanels(force = false): void {
    if (typeof document === "undefined") return;
    const lang = this.env.getLang();
    const snap = this.env.getSnapshot();
    const baseSig = this.computeDynamicPanelRenderSignature(snap, lang);

    const activeSidebarAttr =
      document.getElementById("obsidian-sidebar")?.getAttribute("data-sidebar-tab") ?? "docs";
    const activeDockAttr =
      document.getElementById("aeon-scrubber-dock")?.getAttribute("data-active-dock-tab") ??
      document.getElementById("aeon-scrubber-dock")?.getAttribute("data-active-bottom-tab") ??
      "timeline";
    const activeDrawerAttr =
      document.getElementById("obsidian-editor-pane")?.getAttribute("data-right-view") ?? "doc";

    // 1. Refresh dynamic sidebar panels (lazy render: only when visible or never rendered yet)
    for (const { ext } of this.sidebarTabs.values()) {
      if (ext.isStaticDom) continue;
      const bodyEl = document.getElementById(`sidebar-plugin-body-${ext.id}`);
      if (bodyEl && ext.render) {
        const panelKey = `sidebar:${ext.id}`;
        const filterQ = this.sidebarFilterQueries.get(ext.id) ?? "";
        const sig = `${baseSig}|q:${filterQ}`;
        const isVisible = activeSidebarAttr === ext.id || !bodyEl.closest("[hidden]");
        const neverRendered = !this.lastRenderedPanelSignatures.has(panelKey);
        if ((force || this.lastRenderedPanelSignatures.get(panelKey) !== sig) && (isVisible || neverRendered)) {
          this.renderDynamicSidebarPanelBody(ext, bodyEl, snap, lang, sig);
        }
      }
    }

    // 2. Refresh dynamic bottom dock summaries & panels
    for (const { ext } of this.bottomDockTabs.values()) {
      if (ext.isStaticDom) continue;
      const badgeEl = document.getElementById(`bottom-dock-badge-${ext.id}`);
      if (badgeEl && ext.badgeCount) {
        const count = ext.badgeCount(snap);
        const nextText = count !== null && count !== undefined ? String(count) : "";
        if (badgeEl.textContent !== nextText) badgeEl.textContent = nextText;
        badgeEl.hidden = count === null || count === undefined || count === 0 || count === "0";
      }

      const panelKey = `dock:${ext.id}`;
      const isVisible = activeDockAttr === ext.id;
      const neverRendered = !this.lastRenderedPanelSignatures.has(panelKey);
      if ((force || this.lastRenderedPanelSignatures.get(panelKey) !== baseSig) && (isVisible || neverRendered)) {
        const summaryEl = document.querySelector<HTMLElement>(
          `[data-bottom-dock-summary-for="${ext.id}"]`,
        );
        if (summaryEl && ext.resolveSummary) {
          const sumData = ext.resolveSummary(snap, lang);
          this.populateBottomDockSummaryEl(summaryEl, ext.id, sumData);
        }
        const panelEl = document.querySelector<HTMLElement>(
          `[data-bottom-dock-panel="${ext.id}"]`,
        );
        if (panelEl && ext.renderPanel) {
          this.invokePanelRenderWithTeardown(panelKey, baseSig, () =>
            ext.renderPanel!(panelEl, snap, lang),
          );
        } else {
          this.lastRenderedPanelSignatures.set(panelKey, baseSig);
        }
      }
    }

    // 3. Refresh dynamic right drawer views & headers
    for (const { ext } of this.rightDrawerTabs.values()) {
      if (ext.isStaticDom) continue;
      const panelKey = `drawer:${ext.id}`;
      const isVisible = activeDrawerAttr === ext.id;
      const neverRendered = !this.lastRenderedPanelSignatures.has(panelKey);
      if ((force || this.lastRenderedPanelSignatures.get(panelKey) !== baseSig) && (isVisible || neverRendered)) {
        const headEl = document.querySelector<HTMLElement>(
          `.drawer-head-actions[data-for="${ext.id}"]`,
        );
        if (headEl && ext.renderHeaderActions) {
          ext.renderHeaderActions(headEl, snap, lang);
        }
        const viewEl = document.querySelector<HTMLElement>(
          `.drawer-view[data-drawer-view="${ext.id}"]`,
        );
        if (viewEl && ext.renderView) {
          this.invokePanelRenderWithTeardown(panelKey, baseSig, () =>
            ext.renderView!(viewEl, snap, lang),
          );
        } else {
          this.lastRenderedPanelSignatures.set(panelKey, baseSig);
        }
      }
    }

    // 4. Refresh canvas toolbar button active states
    this.syncCanvasToolbarDomSlots(lang);
  }

  private getActiveFileLiveContent(snap: WorkbenchSnapshot): string {
    if (this.env.getLiveActiveFileContent) {
      return this.env.getLiveActiveFileContent();
    }
    return snap.active_file_content ?? "";
  }

  private insertTabButtonByOrder(
    containerEl: HTMLElement,
    btn: HTMLElement,
    order: number,
    fallbackAnchorEl?: HTMLElement | null,
  ): void {
    btn.dataset.tabOrder = String(order);
    const children = Array.from(containerEl.children) as HTMLElement[];
    for (const child of children) {
      if (child === btn) continue;
      if (fallbackAnchorEl && child === fallbackAnchorEl) {
        containerEl.insertBefore(btn, fallbackAnchorEl);
        return;
      }
      const childOrderStr = child.dataset.tabOrder;
      if (childOrderStr !== undefined) {
        const childOrder = Number(childOrderStr);
        if (Number.isFinite(childOrder) && childOrder > order) {
          containerEl.insertBefore(btn, child);
          return;
        }
      }
    }
    if (fallbackAnchorEl && fallbackAnchorEl.parentElement === containerEl) {
      containerEl.insertBefore(btn, fallbackAnchorEl);
    } else {
      containerEl.appendChild(btn);
    }
  }

  private syncSidebarDomSlots(lang: "zh" | "en", snap: WorkbenchSnapshot): void {
    const ribbonEl = document.getElementById("obsidian-ribbon");
    const sidebarEl = document.getElementById("obsidian-sidebar");
    if (!ribbonEl || !sidebarEl) return;

    const spacerEl = ribbonEl.querySelector<HTMLElement>('div[style*="margin-top:auto"]');
    const sortedTabs = Array.from(this.sidebarTabs.values()).sort(
      (a, b) => (a.ext.order ?? 50) - (b.ext.order ?? 50),
    );

    for (const { pluginId, ext } of sortedTabs) {
      const orderVal = ext.order ?? 50;
      if (ext.isStaticDom) {
        const staticBtn = ribbonEl.querySelector<HTMLElement>(
          `[data-ribbon-tab="${ext.id}"], [data-sidebar-tab="${ext.id}"]`,
        );
        if (staticBtn) staticBtn.dataset.tabOrder = String(orderVal);
        continue;
      }
      const titleText = resolveLocalizedText(ext.title, lang);

      // 1. Ribbon button
      let btn = ribbonEl.querySelector<HTMLElement>(
        `[data-ribbon-tab="${ext.id}"], [data-sidebar-tab="${ext.id}"]`,
      );
      if (!btn) {
        btn = document.createElement("button");
        (btn as HTMLButtonElement).type = "button";
        btn.className = "ribbon-icon ribbon-btn ks-plugin-ribbon-btn";
        btn.dataset.ribbonTab = ext.id;
        btn.dataset.sidebarTab = ext.id;
        btn.dataset.pluginId = pluginId;
        btn.addEventListener("click", (e) => {
          if (ribbonEl.dataset.delegationBound === "true") return;
          e.stopPropagation();
          this.env.activateSidebarTab(ext.id);
        });
      }
      this.insertTabButtonByOrder(ribbonEl, btn, orderVal, spacerEl);
      if (btn.title !== titleText) btn.title = titleText;
      const iconHtml = resolvePluginIconSvg(ext.icon);
      if (btn.innerHTML !== iconHtml) btn.innerHTML = iconHtml;

      // 2. Full-height independent `<section class="sidebar-tab-panel" data-tab-panel="<id>">`
      let panel = sidebarEl.querySelector<HTMLElement>(
        `.sidebar-tab-panel[data-tab-panel="${ext.id}"]`,
      );
      let isNewPanel = false;
      const resolvedPlaceholder =
        resolveLocalizedText(ext.searchPlaceholder, lang) ||
        (lang === "zh" ? "筛选列表项..." : "Filter items...");
      if (!panel) {
        isNewPanel = true;
        panel = document.createElement("section");
        panel.className = "sidebar-tab-panel ks-plugin-sidebar-panel";
        panel.id = `sidebar-panel-${ext.id}`;
        panel.dataset.tabPanel = ext.id;
        panel.dataset.pluginId = pluginId;
        panel.hidden = sidebarEl.getAttribute("data-sidebar-tab") !== ext.id;

        const searchHtml = ext.searchable
          ? `<div class="ks-plugin-sidebar-search-wrap">
              <input type="text" class="ks-input ks-plugin-sidebar-search" id="sidebar-plugin-search-${ext.id}" placeholder="${escapePluginHtml(resolvedPlaceholder)}" />
            </div>`
          : "";

        panel.innerHTML = `
          <div class="sidebar-head sidebar-section-header">
            <span class="sidebar-header-label" id="sidebar-plugin-title-${ext.id}">${escapePluginHtml(titleText)}</span>
            <div class="sidebar-head-actions ks-sidebar-action-group" id="sidebar-plugin-actions-${ext.id}"></div>
          </div>
          ${searchHtml}
          <div class="sidebar-tree ks-plugin-sidebar-body" id="sidebar-plugin-body-${ext.id}"></div>
        `;
        sidebarEl.appendChild(panel);

        const searchInput = panel.querySelector<HTMLInputElement>(
          `#sidebar-plugin-search-${ext.id}`,
        );
        if (searchInput) {
          searchInput.addEventListener("input", () => {
            this.sidebarFilterQueries.set(ext.id, searchInput.value.trim());
            const bodyEl = document.getElementById(`sidebar-plugin-body-${ext.id}`);
            if (bodyEl) {
              this.renderDynamicSidebarPanelBody(
                ext,
                bodyEl,
                this.env.getSnapshot(),
                this.env.getLang(),
              );
            }
          });
        }
      } else {
        const titleSpan = panel.querySelector<HTMLElement>(`#sidebar-plugin-title-${ext.id}`);
        if (titleSpan && titleSpan.textContent !== titleText) titleSpan.textContent = titleText;
        const searchInput = panel.querySelector<HTMLInputElement>(
          `#sidebar-plugin-search-${ext.id}`,
        );
        if (searchInput && searchInput.placeholder !== resolvedPlaceholder) {
          searchInput.placeholder = resolvedPlaceholder;
        }
      }

      // Header actions
      const actionsWrap = panel.querySelector<HTMLElement>(`#sidebar-plugin-actions-${ext.id}`);
      if (actionsWrap) {
        const expectedActionsCount = (ext.headerActions ?? []).length;
        if (isNewPanel || actionsWrap.childElementCount !== expectedActionsCount) {
          actionsWrap.innerHTML = "";
          for (const act of ext.headerActions ?? []) {
            const actBtn = document.createElement("button");
            actBtn.type = "button";
            actBtn.className = "ks-btn";
            actBtn.dataset.pluginActionId = act.id;
            const actLabel = resolveLocalizedText(act.label, lang);
            actBtn.title = actLabel;
            actBtn.innerHTML = `${act.icon ? `<span class="ks-icon">${resolvePluginIconSvg(act.icon)}</span>` : ""}<span>${escapePluginHtml(actLabel)}</span>`;
            actBtn.addEventListener("click", (e) => {
              e.stopPropagation();
              act.onClick();
              this.refreshActiveDynamicPanels(true);
            });
            actionsWrap.appendChild(actBtn);
          }
        } else {
          for (const act of ext.headerActions ?? []) {
            const actBtn = actionsWrap.querySelector<HTMLButtonElement>(
              `button[data-plugin-action-id="${act.id}"]`,
            );
            if (actBtn) {
              const actLabel = resolveLocalizedText(act.label, lang);
              actBtn.title = actLabel;
              actBtn.innerHTML = `${act.icon ? `<span class="ks-icon">${resolvePluginIconSvg(act.icon)}</span>` : ""}<span>${escapePluginHtml(actLabel)}</span>`;
            }
          }
        }
      }

      if (isNewPanel) {
        const bodyEl = panel.querySelector<HTMLElement>(`#sidebar-plugin-body-${ext.id}`);
        if (bodyEl) {
          this.renderDynamicSidebarPanelBody(ext, bodyEl, snap, lang);
        }
      }
    }
  }

  private renderDynamicSidebarPanelBody(
    ext: SidebarTabExtension,
    bodyEl: HTMLElement,
    snap: WorkbenchSnapshot,
    lang: "zh" | "en",
    signature?: string,
  ): void {
    if (!ext.render) return;
    const filterQuery = (this.sidebarFilterQueries.get(ext.id) ?? "").toLowerCase();
    const panelKey = `sidebar:${ext.id}`;
    const resolvedSig =
      signature ?? `${this.computeDynamicPanelRenderSignature(snap, lang)}|q:${filterQuery}`;

    const renderGroupedList = (groups: SidebarListGroupSpec[], emptyMessage?: string) => {
      bodyEl.innerHTML = "";
      let totalRendered = 0;

      for (const group of groups) {
        const filteredItems = filterQuery
          ? group.items.filter(
              (item) =>
                item.title.toLowerCase().includes(filterQuery) ||
                (item.subtitle && item.subtitle.toLowerCase().includes(filterQuery)) ||
                (item.badgeText && item.badgeText.toLowerCase().includes(filterQuery)),
            )
          : group.items;

        if (filteredItems.length === 0) continue;
        totalRendered += filteredItems.length;

        const groupSec = document.createElement("div");
        groupSec.className = "tree-group ks-plugin-tree-group";
        groupSec.innerHTML = `
          <div class="tree-group-head">
            <span class="tree-group-label">${escapePluginHtml(group.title)}</span>
            <span class="tree-group-count">${escapePluginHtml(group.count ?? filteredItems.length)}</span>
          </div>
        `;

        const listWrap = document.createElement("div");
        listWrap.className = "ks-plugin-list-items";

        for (const item of filteredItems) {
          const card = document.createElement("div");
          card.className = "entity-card ks-plugin-list-card";
          card.dataset.itemId = item.id;
          if (item.canvasLink?.nodeId) {
            card.dataset.nodeId = item.canvasLink.nodeId;
          }

          const dotTone = item.statusDot ?? "active";
          const dotColor =
            dotTone === "falsified"
              ? "#F43F5E"
              : dotTone === "stale"
                ? "#F59E0B"
                : dotTone === "info"
                  ? "#38BDF8"
                  : dotTone === "neutral"
                    ? "#78756E"
                    : "#10B981";

          card.innerHTML = `
            <div class="entity-card-top">
              <span class="ks-plugin-item-title-wrap">
                <span class="ks-plugin-status-dot" data-slot="badge-dot" style="background:${dotColor};"></span>
                <span class="entity-name">${escapePluginHtml(item.title)}</span>
              </span>
              ${
                item.badgeText
                  ? `<span class="entity-count-pill">${escapePluginHtml(item.badgeText)}</span>`
                  : item.metaRight
                    ? `<span class="entity-count-pill">${escapePluginHtml(item.metaRight)}</span>`
                    : ""
              }
            </div>
            ${item.subtitle ? `<div class="entity-cases">${escapePluginHtml(item.subtitle)}</div>` : ""}
          `;

          // Hover linkage -> Canvas pulse / spotlight preview
          if (item.canvasLink) {
            card.addEventListener("mouseenter", () => {
              if (item.canvasLink?.highlightNodesOnHover?.length) {
                this.env.pulseNodes(item.canvasLink.highlightNodesOnHover, dotColor);
              } else if (item.canvasLink?.nodeId) {
                this.env.pulseNodes([item.canvasLink.nodeId], dotColor);
              }
            });
          }

          card.addEventListener("click", () => {
            if (item.onClick) {
              item.onClick();
              return;
            }
            if (item.canvasLink?.nodeId) {
              this.env.focusNode(item.canvasLink.nodeId, {
                select: true,
                pinDetailCard: false,
              });
            } else if (item.canvasLink?.territoryCaseId) {
              this.env.focusTerritory(item.canvasLink.territoryCaseId);
            } else if (item.canvasLink?.relPath) {
              void this.env.openFile(item.canvasLink.relPath, { expandDrawer: true });
            }
          });

          listWrap.appendChild(card);
        }

        groupSec.appendChild(listWrap);
        bodyEl.appendChild(groupSec);
      }

      if (totalRendered === 0) {
        bodyEl.innerHTML = `<div class="ks-plugin-empty-state">${escapePluginHtml(
          emptyMessage || (lang === "zh" ? "暂无匹配项" : "No matching items"),
        )}</div>`;
      }
    };

    try {
      this.invokePanelRenderWithTeardown(panelKey, resolvedSig, () =>
        ext.render!({
          snapshot: snap,
          lang,
          filterQuery,
          container: bodyEl,
          renderGroupedList,
        }),
      );
    } catch (err) {
      console.warn(`[KeystonePluginHost] Error rendering sidebar tab '${ext.id}':`, err);
    }
  }

  private unmountDynamicSidebarTabDom(tabId: string): void {
    this.runAndClearPanelTeardown(`sidebar:${tabId}`);
    if (typeof document === "undefined") return;
    const sidebarEl = document.getElementById("obsidian-sidebar");
    const btn = document.querySelector<HTMLElement>(
      `#obsidian-ribbon [data-ribbon-tab="${tabId}"], #obsidian-ribbon [data-sidebar-tab="${tabId}"]`,
    );
    const wasActive =
      btn?.classList.contains("active") || sidebarEl?.getAttribute("data-sidebar-tab") === tabId;
    btn?.remove();
    const panel = document.querySelector<HTMLElement>(
      `#obsidian-sidebar .sidebar-tab-panel[data-tab-panel="${tabId}"]`,
    );
    panel?.remove();
    if (wasActive) {
      this.env.activateSidebarTab("docs");
    }
  }

  private syncSidebarHeaderActionsDomSlots(lang: "zh" | "en"): void {
    const sidebarEl = document.getElementById("obsidian-sidebar");
    if (!sidebarEl) return;

    const existingBtns = sidebarEl.querySelectorAll<HTMLButtonElement>(
      ".ks-plugin-sidebar-hdr-btn",
    );
    const activeIds = new Set(this.sidebarHeaderActions.keys());
    existingBtns.forEach((b) => {
      const id = b.dataset.sidebarHdrActionId;
      const spec = id ? this.sidebarHeaderActions.get(id)?.ext : undefined;
      const parentPanel = b.closest<HTMLElement>(".sidebar-tab-panel[data-tab-panel]");
      if (
        !id ||
        !activeIds.has(id) ||
        (spec && parentPanel && parentPanel.dataset.tabPanel !== (spec.targetTabId || "docs"))
      ) {
        b.remove();
      }
    });

    for (const { pluginId, ext } of this.sidebarHeaderActions.values()) {
      const targetTabId = ext.targetTabId || "docs";
      const targetPanel = sidebarEl.querySelector<HTMLElement>(
        `.sidebar-tab-panel[data-tab-panel="${targetTabId}"]`,
      );
      if (!targetPanel) continue;

      let actionsHost = targetPanel.querySelector<HTMLElement>(
        ".sidebar-head-actions, .ks-sidebar-action-group, .sidebar-doc-actions",
      );
      if (!actionsHost) {
        const headerEl =
          targetPanel.querySelector<HTMLElement>(".sidebar-section-header, .sidebar-head") ??
          targetPanel;
        actionsHost = document.createElement("div");
        actionsHost.className = "sidebar-head-actions ks-sidebar-action-group";
        if (headerEl === targetPanel) {
          targetPanel.insertBefore(actionsHost, targetPanel.firstChild);
        } else {
          headerEl.appendChild(actionsHost);
        }
      }

      let btn = actionsHost.querySelector<HTMLButtonElement>(
        `.ks-plugin-sidebar-hdr-btn[data-sidebar-hdr-action-id="${ext.id}"]`,
      );
      if (!btn) {
        btn = document.createElement("button");
        btn.type = "button";
        btn.className = "ks-btn ks-sidebar-action-btn ks-plugin-sidebar-hdr-btn";
        btn.dataset.sidebarHdrActionId = ext.id;
        btn.dataset.pluginId = pluginId;
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          ext.onClick();
        });
        actionsHost.appendChild(btn);
      }
      const labelText = resolveLocalizedText(ext.label, lang);
      const titleText = resolveLocalizedText(ext.title ?? ext.label, lang);
      btn.title = titleText;
      btn.innerHTML = `${ext.icon ? `<span class="ks-icon">${resolvePluginIconSvg(ext.icon)}</span>` : ""}<span>${escapePluginHtml(labelText)}</span>`;
    }
  }

  private syncBottomDockDomSlots(lang: "zh" | "en", snap: WorkbenchSnapshot): void {
    const tabsEl = document.getElementById("bottom-dock-tabs");
    const summaryWrapEl = document.getElementById("bottom-dock-summary");
    const drawerEl = document.getElementById("bottom-dock-content-drawer");
    if (!tabsEl || !summaryWrapEl || !drawerEl) return;
    const innerDrawerEl =
      drawerEl.querySelector<HTMLElement>(".aeon-dock-layer-content-inner") ?? drawerEl;

    const sortedTabs = Array.from(this.bottomDockTabs.values()).sort(
      (a, b) => (a.ext.order ?? 50) - (b.ext.order ?? 50),
    );

    for (const { pluginId, ext } of sortedTabs) {
      const orderVal = ext.order ?? 50;
      if (ext.isStaticDom) {
        const staticBtn = tabsEl.querySelector<HTMLElement>(`[data-bottom-dock-tab="${ext.id}"]`);
        if (staticBtn) staticBtn.dataset.tabOrder = String(orderVal);
        continue;
      }
      const titleText = resolveLocalizedText(ext.title, lang);

      // 1. Layer 1 Left Tab Button
      let tabBtn = tabsEl.querySelector<HTMLButtonElement>(
        `[data-bottom-dock-tab="${ext.id}"]`,
      );
      if (!tabBtn) {
        tabBtn = document.createElement("button");
        tabBtn.type = "button";
        tabBtn.className = "aeon-dock-tab-btn aeon-dock-tab ks-plugin-dock-tab";
        tabBtn.id = `bottom-dock-tab-${ext.id}`;
        tabBtn.dataset.bottomDockTab = ext.id;
        tabBtn.dataset.pluginId = pluginId;
        tabBtn.setAttribute("role", "tab");
        tabBtn.setAttribute("aria-selected", "false");
        tabBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          this.env.activateBottomDockTab(ext.id, true);
        });
      }
      this.insertTabButtonByOrder(tabsEl, tabBtn, orderVal);
      const badgeVal = ext.badgeCount ? ext.badgeCount(snap) : null;
      const showBadge =
        badgeVal !== null && badgeVal !== undefined && badgeVal !== 0 && badgeVal !== "0";
      tabBtn.innerHTML = `
        <span class="ks-icon">${resolvePluginIconSvg(ext.icon)}</span>
        <span>${escapePluginHtml(titleText)}</span>
        <span class="aeon-dock-tab-badge" id="bottom-dock-badge-${ext.id}" ${showBadge ? "" : "hidden"}>${showBadge ? escapePluginHtml(badgeVal) : ""}</span>
      `;

      // 2. Layer 1 Right Summary Container
      let sumItem = summaryWrapEl.querySelector<HTMLElement>(
        `[data-bottom-dock-summary-for="${ext.id}"]`,
      );
      let isNewSum = false;
      if (!sumItem) {
        isNewSum = true;
        sumItem = document.createElement("div");
        sumItem.className = "aeon-dock-summary-slot aeon-dock-summary-item ks-plugin-dock-summary";
        sumItem.dataset.bottomDockSummaryFor = ext.id;
        sumItem.dataset.pluginId = pluginId;
        sumItem.hidden = true;
        summaryWrapEl.appendChild(sumItem);
      }
      if (isNewSum && ext.resolveSummary) {
        this.populateBottomDockSummaryEl(sumItem, ext.id, ext.resolveSummary(snap, lang));
      }

      // 3. Layer 2 Expandable Panel (`66px` height inside `.aeon-dock-layer-content-inner`)
      let panelEl = innerDrawerEl.querySelector<HTMLElement>(
        `[data-bottom-dock-panel="${ext.id}"]`,
      );
      if (!panelEl) {
        panelEl = document.createElement("div");
        panelEl.className = "aeon-dock-panel ks-plugin-dock-panel";
        panelEl.id = `bottom-dock-panel-${ext.id}`;
        panelEl.dataset.bottomDockPanel = ext.id;
        panelEl.dataset.pluginId = pluginId;
        panelEl.setAttribute("role", "tabpanel");
        panelEl.hidden = true;
        innerDrawerEl.appendChild(panelEl);
        if (ext.renderPanel) {
          const baseSig = this.computeDynamicPanelRenderSignature(snap, lang);
          this.invokePanelRenderWithTeardown(`dock:${ext.id}`, baseSig, () =>
            ext.renderPanel!(panelEl!, snap, lang),
          );
        }
      }
    }
  }

  private populateBottomDockSummaryEl(
    el: HTMLElement,
    tabId: string,
    data: BottomDockSummaryData | null,
  ): void {
    if (!data) {
      el.innerHTML = "";
      return;
    }
    const metricsHtml = (data.metrics ?? [])
      .map(
        (m, idx) =>
          `${idx > 0 ? '<span class="tl-metric-sep">·</span>' : ""}<span class="tl-metric-chip">${escapePluginHtml(m)}</span>`,
      )
      .join("");
    el.innerHTML = `
      <span class="aeon-date-pill" id="plugin-dock-pill-${tabId}">${escapePluginHtml(data.pillText)}</span>
      <span class="aeon-event-summary" id="plugin-dock-summary-text-${tabId}">${escapePluginHtml(data.summaryText)}</span>
      ${metricsHtml ? `<div class="timeline-metrics-strip">${metricsHtml}</div>` : ""}
    `;
  }

  private unmountDynamicBottomDockTabDom(tabId: string): void {
    this.runAndClearPanelTeardown(`dock:${tabId}`);
    if (typeof document === "undefined") return;
    const dockEl = document.getElementById("aeon-scrubber-dock");
    const wasActive =
      dockEl?.getAttribute("data-active-dock-tab") === tabId ||
      dockEl?.getAttribute("data-active-bottom-tab") === tabId;
    document
      .querySelector<HTMLElement>(`#bottom-dock-tabs [data-bottom-dock-tab="${tabId}"]`)
      ?.remove();
    document
      .querySelector<HTMLElement>(`#bottom-dock-summary [data-bottom-dock-summary-for="${tabId}"]`)
      ?.remove();
    document
      .querySelector<HTMLElement>(`#bottom-dock-content-drawer [data-bottom-dock-panel="${tabId}"]`)
      ?.remove();
    if (wasActive) {
      this.env.activateBottomDockTab("timeline", false);
    }
  }

  private syncRightDrawerDomSlots(lang: "zh" | "en", snap: WorkbenchSnapshot): void {
    const segEl = document.getElementById("drawer-view-seg");
    const headEl = document.querySelector<HTMLElement>("#obsidian-editor-pane > .drawer-head");
    const bodyEl = document.querySelector<HTMLElement>(
      "#obsidian-editor-pane > .drawer-full-body",
    );
    if (!segEl || !headEl || !bodyEl) return;

    const sortedTabs = Array.from(this.rightDrawerTabs.values()).sort(
      (a, b) => (a.ext.order ?? 50) - (b.ext.order ?? 50),
    );

    for (const { pluginId, ext } of sortedTabs) {
      const orderVal = ext.order ?? 50;
      if (ext.isStaticDom) {
        const staticBtn = segEl.querySelector<HTMLElement>(
          `.drawer-seg-btn[data-right-view-btn="${ext.id}"]`,
        );
        if (staticBtn) staticBtn.dataset.tabOrder = String(orderVal);
        continue;
      }
      const titleText = resolveLocalizedText(ext.title, lang);

      // 1. Segmented Header Tab Button
      let segBtn = segEl.querySelector<HTMLButtonElement>(
        `.drawer-seg-btn[data-right-view-btn="${ext.id}"]`,
      );
      if (!segBtn) {
        segBtn = document.createElement("button");
        segBtn.type = "button";
        segBtn.className = "drawer-seg-btn ks-plugin-drawer-seg-btn";
        segBtn.dataset.rightViewBtn = ext.id;
        segBtn.dataset.pluginId = pluginId;
        segBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          this.env.activateRightDrawerTab(ext.id);
        });
      }
      this.insertTabButtonByOrder(segEl, segBtn, orderVal);
      segBtn.title = ext.shortcut ? `${titleText} (${ext.shortcut})` : titleText;
      segBtn.innerHTML = `<span class="ks-icon">${resolvePluginIconSvg(ext.icon)}</span><span>${escapePluginHtml(titleText)}</span>`;

      // 2. Contextual Header Actions container
      let actionsEl = headEl.querySelector<HTMLElement>(
        `.drawer-head-actions[data-for="${ext.id}"]`,
      );
      if (!actionsEl) {
        actionsEl = document.createElement("div");
        actionsEl.className = "drawer-head-actions ks-plugin-drawer-head-actions";
        actionsEl.dataset.for = ext.id;
        actionsEl.dataset.pluginId = pluginId;
        headEl.appendChild(actionsEl);
        if (ext.renderHeaderActions) {
          ext.renderHeaderActions(actionsEl, snap, lang);
        }
      }

      // 3. Full-height Drawer View container
      let viewEl = bodyEl.querySelector<HTMLElement>(
        `.drawer-view[data-drawer-view="${ext.id}"]`,
      );
      if (!viewEl) {
        viewEl = document.createElement("div");
        viewEl.className = `drawer-view drawer-view-plugin ks-plugin-drawer-view`;
        viewEl.id = `drawer-view-${ext.id}`;
        viewEl.dataset.drawerView = ext.id;
        viewEl.dataset.pluginId = pluginId;
        bodyEl.appendChild(viewEl);
        if (ext.renderView) {
          const baseSig = this.computeDynamicPanelRenderSignature(snap, lang);
          this.invokePanelRenderWithTeardown(`drawer:${ext.id}`, baseSig, () =>
            ext.renderView!(viewEl!, snap, lang),
          );
        }
      }
    }
  }

  private unmountDynamicRightDrawerTabDom(tabId: string): void {
    this.runAndClearPanelTeardown(`drawer:${tabId}`);
    if (typeof document === "undefined") return;
    const paneEl = document.getElementById("obsidian-editor-pane");
    const wasActive = paneEl?.getAttribute("data-right-view") === tabId;
    document
      .querySelector<HTMLElement>(`#drawer-view-seg .drawer-seg-btn[data-right-view-btn="${tabId}"]`)
      ?.remove();
    document
      .querySelector<HTMLElement>(`#obsidian-editor-pane .drawer-head-actions[data-for="${tabId}"]`)
      ?.remove();
    document
      .querySelector<HTMLElement>(`#obsidian-editor-pane .drawer-view[data-drawer-view="${tabId}"]`)
      ?.remove();
    if (wasActive) {
      this.env.activateRightDrawerTab("doc");
    }
  }

  private syncDocHeaderActionsDomSlots(lang: "zh" | "en"): void {
    let docActionsBar = document.querySelector<HTMLElement>(
      '#obsidian-editor-pane .drawer-head-actions[data-for="doc"]',
    );
    if (!docActionsBar) {
      const headEl = document.querySelector<HTMLElement>("#obsidian-editor-pane > .drawer-head");
      if (!headEl) return;
      docActionsBar = document.createElement("div");
      docActionsBar.className = "drawer-head-actions";
      docActionsBar.dataset.for = "doc";
      const paneEl = document.getElementById("obsidian-editor-pane");
      if ((paneEl?.getAttribute("data-right-view") ?? "doc") === "doc") {
        docActionsBar.classList.add("active");
      }
      headEl.appendChild(docActionsBar);
    }

    const existingBtns = docActionsBar.querySelectorAll<HTMLButtonElement>(
      ".ks-plugin-doc-hdr-btn",
    );
    const activeIds = new Set(this.docHeaderActions.keys());
    existingBtns.forEach((b) => {
      if (!b.dataset.docHdrActionId || !activeIds.has(b.dataset.docHdrActionId)) {
        b.remove();
      }
    });

    for (const { pluginId, ext } of this.docHeaderActions.values()) {
      let btn = docActionsBar.querySelector<HTMLButtonElement>(
        `.ks-plugin-doc-hdr-btn[data-doc-hdr-action-id="${ext.id}"]`,
      );
      if (!btn) {
        btn = document.createElement("button");
        btn.type = "button";
        btn.className = "ks-btn ks-plugin-doc-hdr-btn";
        btn.dataset.docHdrActionId = ext.id;
        btn.dataset.pluginId = pluginId;
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const snap = this.env.getSnapshot();
          ext.onClick(snap.active_file_path ?? "", this.getActiveFileLiveContent(snap));
        });
        docActionsBar.insertBefore(btn, docActionsBar.firstChild);
      }
      const labelText = resolveLocalizedText(ext.label, lang);
      btn.title = labelText;
      btn.innerHTML = `${ext.icon ? `<span class="ks-icon">${resolvePluginIconSvg(ext.icon)}</span>` : ""}<span>${escapePluginHtml(labelText)}</span>`;
    }
  }

  private syncCanvasLayoutDomSlots(lang: "zh" | "en"): void {
    const activeIds = new Set(this.layoutAlgorithms.keys());
    const layoutMenu = document.getElementById("layout-droplist-menu");
    if (layoutMenu) {
      const existingBtns = layoutMenu.querySelectorAll<HTMLButtonElement>(
        ".ks-plugin-layout-opt-btn",
      );
      existingBtns.forEach((b) => {
        if (!b.dataset.layoutOpt || !activeIds.has(b.dataset.layoutOpt)) {
          b.remove();
        }
      });

      for (const { pluginId, ext } of this.layoutAlgorithms.values()) {
        let btn = layoutMenu.querySelector<HTMLButtonElement>(
          `.ks-plugin-layout-opt-btn[data-layout-opt="${ext.id}"]`,
        );
        if (!btn) {
          btn = document.createElement("button");
          btn.type = "button";
          btn.className = "ks-droplist-item ks-plugin-layout-opt-btn";
          btn.dataset.layoutOpt = ext.id;
          btn.dataset.pluginId = pluginId;
          btn.addEventListener("click", (e) => {
            e.stopPropagation();
            this.env.setLayoutAlgorithm(ext.id);
          });
          layoutMenu.appendChild(btn);
        }
        const labelText = resolveLocalizedText(ext.label, lang);
        btn.innerHTML = `<span class="ks-icon">${Icons.layers}</span><span>${escapePluginHtml(labelText)}</span>`;
      }
    }

    const settingsLayoutSelect = document.getElementById(
      "settings-layout-select",
    ) as HTMLSelectElement | null;
    if (settingsLayoutSelect) {
      const existingOpts = settingsLayoutSelect.querySelectorAll<HTMLOptionElement>(
        'option[data-plugin-slot="true"]',
      );
      existingOpts.forEach((opt) => {
        if (!opt.value || !activeIds.has(opt.value)) {
          opt.remove();
        }
      });

      for (const { pluginId, ext } of this.layoutAlgorithms.values()) {
        let opt = settingsLayoutSelect.querySelector<HTMLOptionElement>(
          `option[data-plugin-slot="true"][value="${ext.id}"]`,
        );
        if (!opt) {
          opt = document.createElement("option");
          opt.value = ext.id;
          opt.dataset.pluginSlot = "true";
          opt.dataset.pluginId = pluginId;
          settingsLayoutSelect.appendChild(opt);
        }
        opt.textContent = resolveLocalizedText(ext.label, lang);
      }

      const activeLayout = this.env.getViewportState().layoutAlgo;
      if (activeLayout) {
        settingsLayoutSelect.value = activeLayout;
      }
    }
  }

  private syncCanvasToolbarDomSlots(lang: "zh" | "en"): void {
    const toolbarRight = document.querySelector<HTMLElement>(
      "#obsidian-graph-pane > .pane-tab-bar > div:last-child",
    );
    if (!toolbarRight) return;

    // Remove stale plugin toolbar buttons
    const existingBtns = toolbarRight.querySelectorAll<HTMLButtonElement>(
      ".ks-plugin-toolbar-btn",
    );
    const activeIds = new Set(this.canvasToolbarItems.keys());
    existingBtns.forEach((b) => {
      if (!b.dataset.toolbarItemId || !activeIds.has(b.dataset.toolbarItemId)) {
        b.remove();
      }
    });

    for (const { pluginId, ext } of this.canvasToolbarItems.values()) {
      let btn = toolbarRight.querySelector<HTMLButtonElement>(
        `.ks-plugin-toolbar-btn[data-toolbar-item-id="${ext.id}"]`,
      );
      if (!btn) {
        btn = document.createElement("button");
        btn.type = "button";
        btn.className = "ks-btn ks-plugin-toolbar-btn";
        btn.dataset.toolbarItemId = ext.id;
        btn.dataset.pluginId = pluginId;
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          ext.onClick();
          this.syncCanvasToolbarDomSlots(this.env.getLang());
        });
        toolbarRight.insertBefore(btn, toolbarRight.firstChild);
      }
      const labelText = resolveLocalizedText(ext.label, lang);
      const isActive = ext.active ? ext.active() : false;
      btn.classList.toggle("active", isActive);
      btn.dataset.active = isActive ? "true" : "false";
      btn.title = labelText;
      btn.innerHTML = `${ext.icon ? `<span class="ks-icon">${resolvePluginIconSvg(ext.icon)}</span>` : ""}<span>${escapePluginHtml(labelText)}</span>`;
    }
  }

  // ============================================================================
  // 8. Custom Modal Helper (Never uses `window.prompt` / `window.confirm` / `window.alert`)
  // ============================================================================

  private openPluginCustomModal(
    pluginId: string,
    options: {
      id?: string;
      title: string;
      subtitle?: string;
      bodyHtml: string;
      confirmText?: string;
      cancelText?: string;
      onConfirm?: (modalEl: HTMLElement) => void | boolean | Promise<void | boolean>;
    },
  ): void {
    if (typeof document === "undefined") return;
    const modalId = options.id ?? `ks-plugin-modal-${pluginId}`;
    const existingModal = document.getElementById(modalId) as
      | (HTMLElement & { _cleanupModal?: () => void })
      | null;
    if (existingModal) {
      existingModal._cleanupModal?.();
      existingModal.remove();
    }

    const backdrop = document.createElement("div") as HTMLElement & {
      _cleanupModal?: () => void;
    };
    backdrop.className = "ks-modal-backdrop open";
    backdrop.classList?.add("ks-modal-backdrop", "open");
    backdrop.id = modalId;
    backdrop.dataset.pluginModal = "true";
    backdrop.dataset.pluginId = pluginId;

    const safeTitle = escapePluginHtml(options.title);
    const safeSubtitle = options.subtitle ? escapePluginHtml(options.subtitle) : "";
    const safeCancel = escapePluginHtml(
      options.cancelText ?? (this.env.getLang() === "zh" ? "取消" : "Cancel"),
    );
    const safeConfirm = escapePluginHtml(
      options.confirmText ?? (this.env.getLang() === "zh" ? "确认" : "Confirm"),
    );
    const safeBodyHtml = sanitizePluginHtmlFragment(options.bodyHtml);

    backdrop.innerHTML = `
      <div class="ks-modal-card" data-slot="dialog-content" role="dialog" aria-modal="true">
        <div class="ks-modal-head" data-slot="dialog-header">
          <div>
            <div class="ks-modal-title" data-slot="dialog-title">${safeTitle}</div>
            ${safeSubtitle ? `<div class="ks-modal-subtitle" data-slot="dialog-description">${safeSubtitle}</div>` : ""}
          </div>
          <button type="button" class="ks-btn" data-plugin-modal-close="true">${Icons.close}</button>
        </div>
        <div class="ks-modal-body">${safeBodyHtml}</div>
        <div class="ks-modal-foot" data-slot="dialog-footer">
          <button type="button" class="ks-btn" data-plugin-modal-close="true">${safeCancel}</button>
          ${
            options.onConfirm
              ? `<button type="button" class="ks-btn ks-btn-primary" data-plugin-modal-confirm="true">${safeConfirm}</button>`
              : ""
          }
        </div>
      </div>
    `;

    const onEscKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.stopPropagation();
        closeModal();
      }
    };

    const closeModal = () => {
      document.removeEventListener("keydown", onEscKeyDown);
      backdrop.remove();
    };
    backdrop._cleanupModal = () => {
      document.removeEventListener("keydown", onEscKeyDown);
    };

    document.addEventListener("keydown", onEscKeyDown);
    backdrop.querySelectorAll("[data-plugin-modal-close]").forEach((el) => {
      el.addEventListener("click", closeModal);
    });
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeModal();
    });

    const confirmBtn = backdrop.querySelector<HTMLButtonElement>("[data-plugin-modal-confirm]");
    if (confirmBtn && options.onConfirm) {
      confirmBtn.addEventListener("click", async () => {
        const shouldClose = await options.onConfirm!(backdrop);
        if (shouldClose !== false) {
          closeModal();
        }
      });
    }

    document.body.appendChild(backdrop);
  }

  // ============================================================================
  // 9. Third-Party Plugin Loader from URL (ESM, UMD/IIFE Script, JSON Manifest, & Demo URL)
  // ============================================================================

  async loadPluginFromUrl(
    rawUrl: string,
    options?: { forceEnable?: boolean; cachedSource?: string },
  ): Promise<InstalledPluginRecord> {
    const trimmedUrl = rawUrl.trim();
    if (!trimmedUrl) {
      throw new Error(
        this.env.getLang() === "zh" ? "请输入有效的插件链接 URL" : "Please enter a valid plugin URL",
      );
    }

    if (!this.thirdPartyEnabled) {
      throw new Error(
        this.env.getLang() === "zh"
          ? "请先在上方开启「允许加载第三方插件」开关"
          : "Please enable 'Allow Third-Party Plugins' first",
      );
    }

    // Expose SDK on `globalThis` so remote UMD/IIFE or ESM scripts can access `KeystonePluginSDK`
    this.exposeGlobalPluginSdk();

    let definition: KeystonePluginDefinition | null =
      this.resolvePresetUrlPluginDefinition(trimmedUrl);
    let sourceCodeToCache: string | undefined = options?.cachedSource;

    if (!definition) {
      // 2. Fetch or dynamic import from HTTP(S) / localhost / data / blob URL
      try {
        if (!sourceCodeToCache && typeof fetch === "function") {
          const resp = await fetch(trimmedUrl, { cache: "no-store" });
          if (!resp.ok) {
            throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
          }
          const contentType = resp.headers.get("content-type") ?? "";
          const text = await resp.text();

          // Check if the URL points to a JSON manifest
          if (trimmedUrl.endsWith(".json") || contentType.includes("application/json")) {
            const manifestJson = JSON.parse(text) as KeystonePluginManifest & {
              main?: string;
              entry?: string;
            };
            const entryRel = manifestJson.main ?? manifestJson.entry;
            if (entryRel) {
              const resolvedEntryUrl = new URL(entryRel, trimmedUrl).toString();
              const entryResp = await fetch(resolvedEntryUrl, { cache: "no-store" });
              if (!entryResp.ok) {
                throw new Error(`Failed to fetch plugin entry: HTTP ${entryResp.status}`);
              }
              sourceCodeToCache = await entryResp.text();
              definition = await this.evaluatePluginSourceCode(
                sourceCodeToCache,
                resolvedEntryUrl,
                manifestJson,
              );
            }
          } else {
            sourceCodeToCache = text;
            definition = await this.evaluatePluginSourceCode(sourceCodeToCache, trimmedUrl);
          }
        } else if (sourceCodeToCache) {
          definition = await this.evaluatePluginSourceCode(sourceCodeToCache, trimmedUrl);
        }
      } catch (fetchErr) {
        // Fallback: try native browser ESM `import(url)` directly
        try {
          const mod = await import(/* @vite-ignore */ trimmedUrl);
          definition = (mod.default ?? mod.plugin ?? null) as KeystonePluginDefinition | null;
        } catch {
          throw fetchErr;
        }
      }
    }

    if (!definition || !definition.manifest?.id || typeof definition.activate !== "function") {
      throw new Error(
        this.env.getLang() === "zh"
          ? "无效的插件格式：必须包含 manifest.id 与 activate(ctx) 函数"
          : "Invalid plugin format: must export manifest.id and activate(ctx)",
      );
    }

    definition.manifest.sourceUrl = trimmedUrl;
    definition.manifest.trustTier = "third-party";

    const record = await this.registerPlugin(definition, {
      trustTier: "third-party",
      sourceUrl: trimmedUrl,
      cachedSource: sourceCodeToCache,
      forceEnable: options?.forceEnable ?? true,
    });

    return record;
  }

  private resolvePresetUrlPluginDefinition(trimmedUrl: string): KeystonePluginDefinition | null {
    return resolvePresetUrlPluginDefinition(trimmedUrl);
  }

  private async evaluatePluginSourceCode(
    sourceCode: string,
    sourceUrl: string,
    manifestOverride?: KeystonePluginManifest,
  ): Promise<KeystonePluginDefinition> {
    let capturedPlugin: KeystonePluginDefinition | null = null;
    const sdk = {
      defineKeystonePlugin: (def: KeystonePluginDefinition) => {
        capturedPlugin = def;
        return def;
      },
      registerKeystonePlugin: (def: KeystonePluginDefinition) => {
        capturedPlugin = def;
        return def;
      },
      Icons,
      primitives: {
        renderBadgeHtml: renderShadcnBadgeHtml,
        renderButtonHtml: renderShadcnButtonHtml,
        renderCardHtml: renderShadcnCardHtml,
        renderInputHtml: renderShadcnInputHtml,
        renderSwitchHtml: renderShadcnSwitchHtml,
      },
    };

    const cjsModule: { exports: Record<string, unknown> | KeystonePluginDefinition } = {
      exports: {},
    };

    // Transform simple ESM `export default` or `export const plugin =` into CommonJS assignment
    // so multi-statement ESM bundles and CommonJS scripts both work cleanly.
    const normalizedCode = sourceCode
      .replace(/^\s*export\s+default\s+/gm, "module.exports.default = ")
      .replace(/^\s*export\s+(?:const|let|var)\s+plugin\s*=\s*/gm, "module.exports.plugin = ");

    const fn = new Function(
      "KeystonePluginSDK",
      "defineKeystonePlugin",
      "Icons",
      "module",
      "exports",
      `"use strict";\n${normalizedCode}\n//# sourceURL=${sourceUrl}`,
    );
    const returned = fn(sdk, sdk.defineKeystonePlugin, Icons, cjsModule, cjsModule.exports);
    const expObj = cjsModule.exports as Record<string, unknown>;
    const cjsResolved =
      typeof expObj?.activate === "function" && expObj?.manifest
        ? (expObj as unknown as KeystonePluginDefinition)
        : ((expObj?.default ?? expObj?.plugin ?? null) as KeystonePluginDefinition | null);

    const resolved = (returned ?? capturedPlugin ?? cjsResolved) as KeystonePluginDefinition | null;
    if (!resolved) {
      throw new Error("Plugin script did not return or register a plugin definition");
    }
    if (manifestOverride) {
      resolved.manifest = {
        ...manifestOverride,
        ...resolved.manifest,
      };
    }
    return resolved;
  }

  exposeGlobalPluginSdk(): void {
    const g = globalThis as unknown as Record<string, unknown>;
    g.KeystonePluginSDK = {
      defineKeystonePlugin,
      Icons,
      primitives: {
        renderBadgeHtml: renderShadcnBadgeHtml,
        renderButtonHtml: renderShadcnButtonHtml,
        renderCardHtml: renderShadcnCardHtml,
        renderInputHtml: renderShadcnInputHtml,
        renderSwitchHtml: renderShadcnSwitchHtml,
      },
    };
  }

  async restorePersistedThirdPartyPlugins(): Promise<void> {
    const state = this.loadPersistedStateHeader();
    if (!state.installedThirdPartyUrls.length) return;
    for (const item of state.installedThirdPartyUrls) {
      if (this.plugins.has(item.id)) continue;
      try {
        const presetDef = this.resolvePresetUrlPluginDefinition(item.url);
        if (presetDef) {
          await this.registerPlugin(presetDef, {
            trustTier: "third-party",
            sourceUrl: item.url,
            cachedSource: item.cachedSource,
            forceEnable: state.enabledMap[item.id] ?? true,
          });
        } else if (item.cachedSource) {
          const def = await this.evaluatePluginSourceCode(item.cachedSource, item.url);
          def.manifest.sourceUrl = item.url;
          def.manifest.trustTier = "third-party";
          await this.registerPlugin(def, {
            trustTier: "third-party",
            sourceUrl: item.url,
            cachedSource: item.cachedSource,
            forceEnable: state.enabledMap[item.id] ?? true,
          });
        }
      } catch (err) {
        console.warn(`[KeystonePluginHost] Could not restore third-party plugin '${item.id}':`, err);
      }
    }
  }
}
