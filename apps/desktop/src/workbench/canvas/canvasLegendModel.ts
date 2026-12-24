// Single source of truth for the canvas legend, controls, and shortcuts rendered by `<CanvasHelpPopoverIsland />`.
import type { NodeClass } from "../../types.ts";
import { NODE_CLASS_COLORS } from "./drawPrimitives.ts";
import { resolveEdgeRelationStyle } from "./edgeStyling.ts";

export type LegendNodeClass = Exclude<NodeClass, "unclassified">;

export interface LegendClassEntry {
  cls: LegendNodeClass;
  dotVariant: "solid" | "ring" | "hollow" | "bullseye";
  color: string;
  labelKey: `legend.class.${LegendNodeClass}`;
}

export const CANVAS_LEGEND_STATUS_COLORS = {
  stale: "#F59E0B",
  falsified: "#F43F5E",
} as const;

export const CANVAS_LEGEND_CLASS_ITEMS: readonly LegendClassEntry[] = [
  { cls: "evidence", dotVariant: "solid", color: NODE_CLASS_COLORS.evidence, labelKey: "legend.class.evidence" },
  { cls: "claim", dotVariant: "solid", color: NODE_CLASS_COLORS.claim, labelKey: "legend.class.claim" },
  { cls: "question", dotVariant: "ring", color: NODE_CLASS_COLORS.question, labelKey: "legend.class.question" },
  { cls: "option", dotVariant: "hollow", color: NODE_CLASS_COLORS.option, labelKey: "legend.class.option" },
  { cls: "decision", dotVariant: "solid", color: NODE_CLASS_COLORS.decision, labelKey: "legend.class.decision" },
  { cls: "outcome", dotVariant: "bullseye", color: NODE_CLASS_COLORS.outcome, labelKey: "legend.class.outcome" },
  { cls: "goal", dotVariant: "bullseye", color: NODE_CLASS_COLORS.goal, labelKey: "legend.class.goal" },
  { cls: "principle", dotVariant: "solid", color: NODE_CLASS_COLORS.principle, labelKey: "legend.class.principle" },
];

export const CANVAS_LEGEND_EDGE_SPECS = {
  causes: {
    startColor: NODE_CLASS_COLORS.evidence,
    endColor: NODE_CLASS_COLORS.decision,
    labelKey: "legend.edge.causes",
    tipKey: "legend.edge.causesTip",
  },
  supports: {
    stroke: "#D4D2CA",
    labelKey: "legend.edge.supports",
  },
  depends_on: {
    stroke: "#D4D2CA",
    dashArray: "0.1 3.2",
    labelKey: "legend.edge.depends_on",
  },
  links: {
    stroke: "#D4D2CA",
    strokeOpacity: 0.45,
    labelKey: "legend.edge.links",
    tipKey: "legend.edge.linksTip",
  },
  falsifies: {
    stroke: resolveEdgeRelationStyle("FALSIFIES").fixedHex ?? CANVAS_LEGEND_STATUS_COLORS.falsified,
    dashArray: "3.5 2.2",
    labelKey: "legend.edge.falsifies",
  },
  supersedes: {
    stroke: resolveEdgeRelationStyle("SUPERSEDES").fixedHex ?? "#A1A1AA",
    dashArray: "3.5 2.2",
    labelKey: "legend.edge.supersedes",
  },
} as const;

export interface CanvasHelpControlRow {
  labelKey: string;
  keyLabelKey: string;
}

export const CANVAS_HELP_CONTROL_ROWS: readonly CanvasHelpControlRow[] = [
  { labelKey: "help.clickNode", keyLabelKey: "help.clickNodeKey" },
  { labelKey: "help.multiSelect", keyLabelKey: "help.multiSelectKey" },
  { labelKey: "help.boxSelect", keyLabelKey: "help.boxSelectKey" },
  { labelKey: "help.clearSelection", keyLabelKey: "help.clearSelectionKey" },
  { labelKey: "help.discussSelection", keyLabelKey: "canvas.discussSelection" },
  { labelKey: "help.dragNode", keyLabelKey: "help.dragNodeKey" },
  { labelKey: "help.space3d", keyLabelKey: "help.space3dKey" },
  { labelKey: "help.rotate3d", keyLabelKey: "help.rotate3dKey" },
  { labelKey: "help.panZoom", keyLabelKey: "help.panZoomKey" },
];

export interface CanvasHelpShortcutRow {
  labelKey: string;
  kbd: string;
}

export const CANVAS_HELP_SHORTCUT_ROWS: readonly CanvasHelpShortcutRow[] = [
  { labelKey: "help.scAgent", kbd: "⌘J / ⌘K" },
  { labelKey: "help.scStage", kbd: "⌘\\" },
  { labelKey: "help.scZoom", kbd: "⌘+ / ⌘- / ⌘0" },
  { labelKey: "help.scDim", kbd: "1 / 2 / 3" },
  { labelKey: "help.scGuideReturn", kbd: "Alt + ←" },
  { labelKey: "help.scEsc", kbd: "Esc" },
  { labelKey: "help.clickAway", kbd: "Click" },
];
