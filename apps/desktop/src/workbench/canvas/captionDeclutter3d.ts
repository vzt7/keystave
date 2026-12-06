// Pure screen-space priority decluttering and camera-depth cueing for 3D floating node captions.
// Keeps foreground, focused, alert, and high-tier landmark captions crisp while hiding overlapping
// low-priority resting pills (sculptures and their pointer hit-boxes remain 100% interactive).

export interface Caption3DDeclutterCandidate {
  cleanId: string;
  /** Projected anchor X in logical world space (`item.topX`). */
  topX: number;
  /** Projected anchor Y in logical world space (`item.topY`). */
  topY: number;
  /** Camera depth (`item.depth`; smaller = closer to camera). */
  depth: number;
  /** Structural centrality weight in `[0, 1]`. */
  nodeWeight: number;
  /** Semantic class (`goal`, `principle`, `decision`, ...). */
  nodeClass?: string;
  /** Effective status (`active`, `stale`, `falsified`). */
  effectiveStatus: string;
  /** True for non-main what-if nodes. */
  isWhatIf: boolean;
  /** True when dimmed outside the active file scope. */
  isOtherDoc: boolean;
  /** Always kept (focused, selected, hovered, highlighted entity, territory spotlight, or expanding). */
  forceKeep: boolean;
  /** Estimated resting pill width in world units. */
  estWidth: number;
  /** Estimated resting pill height in world units. */
  estHeight: number;
}

/** Screen-space breathing padding (CSS px) enforced between adjacent resting 3D caption pills. */
export const CAPTION_3D_DECLUTTER_PAD_X = 6;
export const CAPTION_3D_DECLUTTER_PAD_Y = 5;

function semanticTierPriorityBonus(nodeClass: string | undefined): number {
  switch (nodeClass) {
    case "goal":
      return 44;
    case "principle":
      return 40;
    case "decision":
      return 24;
    case "outcome":
      return 20;
    case "option":
      return 10;
    default:
      return 0;
  }
}

/**
 * Computes front-to-back camera-depth alpha attenuation for a resting 3D caption pill so
 * foreground labels read crisply ahead of midground/background rows without popping.
 */
export function computeCaptionDepthAlpha3D(
  depth: number,
  minDepth: number,
  depthSpan: number,
  isFocusedOrAlert: boolean,
): number {
  if (isFocusedOrAlert || !Number.isFinite(depth) || depthSpan <= 1e-3) {
    return 1.0;
  }
  const t = Math.max(0, Math.min(1, (depth - minDepth) / depthSpan));
  return 1.0 - t * 0.20;
}

interface ScoredCandidate {
  idx: number;
  priority: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const reusableVisibleSet = new Set<string>();
const reusableScored: ScoredCandidate[] = [];
const reusableAcceptedCoords: number[] = [];

/**
 * Selects non-overlapping resting 3D captions in priority order:
 * `forceKeep (selected/hovered/spotlight/expanding) > alerts (falsified/stale) > skyline landmarks
 * (goal/principle/decision/outcome) + structural hub weight > closer camera depth`.
 *
 * Returns a reusable `Set<string>` of `cleanId`s whose caption pills should render this frame.
 */
export function selectVisibleRestingCaptions3D(
  candidates: ReadonlyArray<Caption3DDeclutterCandidate>,
  zoom: number,
  outSet: Set<string> = reusableVisibleSet,
): Set<string> {
  outSet.clear();
  const count = candidates.length;
  if (count === 0) return outSet;

  const safeZoom = Math.max(0.08, Number.isFinite(zoom) ? zoom : 1);
  let minDepth = Number.POSITIVE_INFINITY;
  let maxDepth = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < count; i++) {
    const d = candidates[i]!.depth;
    if (d < minDepth) minDepth = d;
    if (d > maxDepth) maxDepth = d;
  }
  const depthSpan = Math.max(120, maxDepth - minDepth);

  reusableScored.length = 0;
  reusableAcceptedCoords.length = 0;

  for (let i = 0; i < count; i++) {
    const c = candidates[i]!;
    const halfW = c.estWidth * 0.5 * safeZoom + CAPTION_3D_DECLUTTER_PAD_X;
    const hPx = c.estHeight * safeZoom + CAPTION_3D_DECLUTTER_PAD_Y;
    const cx = c.topX * safeZoom;
    const topY = (c.topY + 13) * safeZoom;
    const x0 = cx - halfW;
    const y0 = topY - CAPTION_3D_DECLUTTER_PAD_Y * 0.5;
    const x1 = cx + halfW;
    const y1 = topY + hPx;

    if (c.forceKeep) {
      outSet.add(c.cleanId);
      reusableAcceptedCoords.push(x0, y0, x1, y1);
      continue;
    }

    const depthNorm = Math.max(0, Math.min(1, (c.depth - minDepth) / depthSpan));
    const statusBonus =
      c.effectiveStatus === "falsified" ? 36 : c.effectiveStatus === "stale" ? 28 : 0;
    const priority =
      (c.isOtherDoc ? -60 : 0) +
      statusBonus +
      (c.isWhatIf ? 14 : 0) +
      semanticTierPriorityBonus(c.nodeClass) +
      c.nodeWeight * 24 -
      depthNorm * 22;

    reusableScored.push({ idx: i, priority, x0, y0, x1, y1 });
  }

  reusableScored.sort((a, b) => b.priority - a.priority || a.idx - b.idx);

  for (let i = 0; i < reusableScored.length; i++) {
    const item = reusableScored[i]!;
    let overlaps = false;
    const acceptedLen = reusableAcceptedCoords.length;
    for (let j = 0; j < acceptedLen; j += 4) {
      if (
        item.x0 < reusableAcceptedCoords[j + 2]! &&
        item.x1 > reusableAcceptedCoords[j]! &&
        item.y0 < reusableAcceptedCoords[j + 3]! &&
        item.y1 > reusableAcceptedCoords[j + 1]!
      ) {
        overlaps = true;
        break;
      }
    }
    if (!overlaps) {
      outSet.add(candidates[item.idx]!.cleanId);
      reusableAcceptedCoords.push(item.x0, item.y0, item.x1, item.y1);
    }
  }

  return outSet;
}
