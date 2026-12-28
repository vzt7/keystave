// Canvas hit-box, viewport, spline and temporal-transition types.
import type {
  CanvasDocScopeMode,
  LayoutAlgorithmId,
  TerritoryPaddingMode,
  ViewPresetId,
} from "../core/types.ts";

export interface NodeTemporalTransitionState {
  presence: number;
  pulse: number;
  accentHex: string;
  /** Camera-lead hold remaining (seconds) before presence/status/accent begin morphing. */
  holdSec?: number;
  /** Deferred pulse (`[0 .. 1]`) ignited once `holdSec` finishes so pulse isn't spent off-screen. */
  pendingPulse?: number;
  /** Pre-step effective status held visually while `holdSec > 0` during status changes or fade-outs. */
  heldStatus?: string;
  /** Optional custom exponential morph rate (`1/s`) for timeline narrative pacing. */
  morphRate?: number;
  /** Last observed effective status so live invalidations / timeline scrubs trigger cleave or alert flashes. */
  lastStatus?: string;
  /** Decaying `[0 .. 1]` burst triggered on live status transition (`falsified` / `stale` / `restored`). */
  statusFlash?: number;
  /** Semantic direction of the active `statusFlash` micro-animation. */
  statusFlashKind?: "falsified" | "stale" | "restored";
}

export interface WorldBoundsBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  centerX: number;
  centerY: number;
}

export interface CanvasViewportPersistedState {
  panX: number;
  panY: number;
  zoom: number;
  cameraYaw: number;
  cameraPitch: number;
  viewMode: "2d" | "3d";
  viewPreset: ViewPresetId;
  layoutAlgo: LayoutAlgorithmId;
  layoutSpacing?: TerritoryPaddingMode;
  themeId?: string;
  canvasScope?: CanvasDocScopeMode;
}

export interface WorldNodeHitBox {
  node_id: string;
  branch_id: string;
  case_id: string;
  line_number: number;
  nodeWx: number;
  nodeWy: number;
  nodeWz?: number;
  wx: number;
  wy: number;
  ww: number;
  wh: number;
  isActiveDoc: boolean;
  isSelectable: boolean;
}

/** A what-if action can switch to a different branch from the card it sits on. */
interface NodeActionOwner {
  node_id: string;
  owner_branch_id: string;
}

export interface WorldSourceChipHitBox extends NodeActionOwner {
  key: string;
  case_id: string;
  raw_source: string;
  rel_path: string;
  label: string;
  wx: number;
  wy: number;
  ww: number;
  wh: number;
}

export interface WorldWhatIfChipHitBox extends NodeActionOwner {
  key: string;
  branch_id: string;
  action: "switch-branch" | "create-branch" | "append-step";
  wx: number;
  wy: number;
  ww: number;
  wh: number;
}

export interface WorldPluginChipHitBox extends NodeActionOwner {
  key: string;
  chip_id: string;
  wx: number;
  wy: number;
  ww: number;
  wh: number;
  onActivate: () => void | Promise<void>;
}

/** Causal-link row on an inspect-tier node detail card; clicking it focuses the peer node. */
export interface WorldCardRelationHitBox extends NodeActionOwner {
  key: string;
  peer_id: string;
  peer_branch_id: string;
  peer_case_id: string;
  peer_line_number: number;
  wx: number;
  wy: number;
  ww: number;
  wh: number;
}

/** Clickable `@entity` chip on an inspect-tier node detail card; toggles `highlight_entity_thread` in place. */
export interface WorldCardEntityHitBox extends NodeActionOwner {
  key: string;
  entity_name: string;
  wx: number;
  wy: number;
  ww: number;
  wh: number;
}

/** Truncated (`…`) or omitted (`+N`) text region on a node detail card; hovering shows the full text. */
export interface WorldCardTooltipHitBox {
  key: string;
  node_id: string;
  text: string;
  wx: number;
  wy: number;
  ww: number;
  wh: number;
}

/** Cross-document edge bundle count badge; hover fans out & summarizes, click focuses its endpoint nodes. */
export interface WorldEdgeBundleBadgeHitBox {
  key: string;
  caseA: string;
  caseB: string;
  count: number;
  relationCounts: Array<{ relation: string; count: number }>;
  endpointNodeIds: string[];
  /** World-space center of the badge (anchor held steady while hovered). */
  cx: number;
  cy: number;
  wx: number;
  wy: number;
  ww: number;
  wh: number;
  isDimmed: boolean;
}

export interface WorldSwimlaneHeaderHitBox {
  key: string;
  case_id: string;
  branch_id: string;
  pivot_node_id: string;
  title?: string;
  titleTruncated?: boolean;
  wx: number;
  wy: number;
  ww: number;
  wh: number;
  isSelectable?: boolean;
  headerOriginX?: number;
  headerOriginY?: number;
  headerTx?: number;
  headerTy?: number;
  headerBx?: number;
  headerBy?: number;
  headerLocalMinX?: number;
  headerLocalMaxX?: number;
  headerLocalMinY?: number;
  headerLocalMaxY?: number;
}

export interface WorldTerritoryHitBox {
  case_id: string;
  rel_path: string;
  title: string;
  titleTruncated?: boolean;
  wx: number;
  wy: number;
  ww: number;
  wh: number;
  headerWx: number;
  headerWy: number;
  headerWw: number;
  headerWh: number;
  headerOriginX?: number;
  headerOriginY?: number;
  headerTx?: number;
  headerTy?: number;
  headerBx?: number;
  headerBy?: number;
  headerLocalMinX?: number;
  headerLocalMaxX?: number;
  headerLocalMinY?: number;
  headerLocalMaxY?: number;
  groundMinX?: number;
  groundMinY?: number;
  groundMaxX?: number;
  groundMaxY?: number;
  /** 3D cluster centroid anchor used for volumetric 3D title dragging. */
  anchorWx?: number;
  anchorWy?: number;
  anchorWz?: number;
  /** True when a volumetric 3D secondary title has faded out at far zoom / overlap so pointer hit-testing skips it. */
  headerHidden?: boolean;
  /** Localized tooltip summarizing absorbed secondary clusters when a volumetric 3D plaque displays a `+N` aggregate badge. */
  clusterSummaryTooltip?: string;
  isActiveDoc: boolean;
  isSelectable: boolean;
}

export interface SculptureObstacle3D {
  id: string;
  wx: number;
  wy: number;
  wz: number;
  scale3d?: number;
}

export interface EdgeArchState3D {
  archLiftZ: number;
  lateralShift: number;
}

export interface CardObstacleBox2D {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface EdgeSplineOffsets2D {
  dC1x: number;
  dC1y: number;
  dC2x: number;
  dC2y: number;
}

/** Control points last solved for one 2D edge and the routing signature they were solved against. */
export interface EdgeSplineSolveMemo2D {
  signature: string;
  ctrl: { c1x: number; c1y: number; c2x: number; c2y: number };
  /** The eased offsets reached `ctrl` and re-solving from there returned `ctrl` again (a fixed point). */
  settled: boolean;
  /** Optional scene geometry digest when `settled` was last verified. */
  geometryDigest?: number;
  /** Layout algorithm under which a Worker pre-solved this route (`T3.3`). */
  workerAlgo?: LayoutAlgorithmId;
  workerLayoutId?: number;
  /** Relative control offsets (`c1 - s`, `c2 - t`) from a Worker pre-solve (`T3.3`). */
  workerOffsets?: EdgeSplineOffsets2D;
}

/** Elevated 3D arch target last solved for one 3D edge and the routing signature it was solved against. */
export interface EdgeSplineSolveMemo3D {
  signature: string;
  target: EdgeArchState3D;
  /** The eased arch state reached `target` and re-solving from there returned `target` again. */
  settled: boolean;
  /** Optional scene geometry digest when `settled` was last verified. */
  geometryDigest?: number;
  /** Layout algorithm under which a Worker pre-solved this route (`T3.3`). */
  workerAlgo?: LayoutAlgorithmId;
  workerLayoutId?: number;
}

