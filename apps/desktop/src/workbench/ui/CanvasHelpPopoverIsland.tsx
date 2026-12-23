// React Island for `#canvas-help-popover` (semantic node legend, edge grammar, canvas controls & shortcuts).
import { type CSSProperties, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useSlidingTabIndicator } from "#hooks/useSlidingTabIndicator";
import {
  CANVAS_HELP_CONTROL_ROWS,
  CANVAS_HELP_SHORTCUT_ROWS,
  CANVAS_LEGEND_CLASS_ITEMS,
  CANVAS_LEGEND_EDGE_SPECS,
  CANVAS_LEGEND_STATUS_COLORS,
  type LegendClassEntry,
} from "../canvas/canvasLegendModel.ts";
import { t } from "../core/i18n.ts";
import { useHudStore } from "./useHudStore.ts";

export type CanvasHelpTabId = "legend" | "controls";

function dotClassName(variant: LegendClassEntry["dotVariant"]): string {
  switch (variant) {
    case "ring":
      return "legend-dot legend-dot-ring";
    case "hollow":
      return "legend-dot legend-dot-hollow";
    case "bullseye":
      return "legend-dot legend-dot-bullseye";
    default:
      return "legend-dot";
  }
}

function dotStyle(entry: LegendClassEntry): CSSProperties {
  if (entry.dotVariant === "solid") {
    return { background: entry.color };
  }
  return { "--legend-accent": entry.color } as CSSProperties;
}

export function CanvasHelpPopoverIsland() {
  const lang = useHudStore((s) => s.lang);
  const [activeTab, setActiveTab] = useState<CanvasHelpTabId>("legend");
  const tabsRef = useRef<HTMLDivElement | null>(null);

  const tabsSliderHandle = useSlidingTabIndicator(
    tabsRef,
    {
      activeSelector: ".chp-tab-btn.active",
      axis: "x",
    },
    [activeTab, lang],
  );

  const container =
    typeof document !== "undefined" ? document.getElementById("canvas-help-popover") : null;
  if (!container) return null;

  const { causes, supports, depends_on, links, falsifies, supersedes } = CANVAS_LEGEND_EDGE_SPECS;

  const selectTab = (next: CanvasHelpTabId) => {
    setActiveTab(next);
    requestAnimationFrame(() => tabsSliderHandle.current?.sync());
  };

  return createPortal(
    <>
      <div
        ref={tabsRef}
        className="chp-tabs"
        id="canvas-help-tabs"
        role="tablist"
        aria-label={t("help.tabsLabel")}
        data-active-help-tab={activeTab}
        onKeyDown={(ev) => {
          if (
            ev.key !== "ArrowLeft" &&
            ev.key !== "ArrowRight" &&
            ev.key !== "Home" &&
            ev.key !== "End"
          ) {
            return;
          }
          ev.preventDefault();
          const next: CanvasHelpTabId =
            ev.key === "Home"
              ? "legend"
              : ev.key === "End"
                ? "controls"
                : activeTab === "legend"
                  ? "controls"
                  : "legend";
          selectTab(next);
          tabsRef.current?.querySelector<HTMLButtonElement>(`[data-help-tab="${next}"]`)?.focus();
        }}
      >
        <span className="chp-tab-slider" data-slot="tab-slider" aria-hidden="true" />
        <button
          type="button"
          id="canvas-help-tab-legend"
          className={`chp-tab-btn${activeTab === "legend" ? " active" : ""}`}
          role="tab"
          aria-selected={activeTab === "legend" ? "true" : "false"}
          aria-controls="canvas-help-panel-legend"
          tabIndex={activeTab === "legend" ? 0 : -1}
          data-help-tab="legend"
          onClick={(ev) => {
            ev.stopPropagation();
            selectTab("legend");
          }}
        >
          <span data-i18n="help.legendTitle">{t("help.legendTitle")}</span>
        </button>
        <button
          type="button"
          id="canvas-help-tab-controls"
          className={`chp-tab-btn${activeTab === "controls" ? " active" : ""}`}
          role="tab"
          aria-selected={activeTab === "controls" ? "true" : "false"}
          aria-controls="canvas-help-panel-controls"
          tabIndex={activeTab === "controls" ? 0 : -1}
          data-help-tab="controls"
          onClick={(ev) => {
            ev.stopPropagation();
            selectTab("controls");
          }}
        >
          <span data-i18n="help.tabControlsShortcuts">{t("help.tabControlsShortcuts")}</span>
        </button>
      </div>

      <div
        className={`chp-panel${activeTab === "legend" ? " active" : ""}`}
        id="canvas-help-panel-legend"
        role="tabpanel"
        aria-labelledby="canvas-help-tab-legend"
        hidden={activeTab !== "legend"}
      >
        <div className="chp-section">
          <div className="chp-legend-label" data-i18n="legend.classesLabel">
            {t("legend.classesLabel")}
          </div>
          <div className="chp-legend-grid chp-legend-classes">
            {CANVAS_LEGEND_CLASS_ITEMS.map((item) => (
              <span className="chp-legend-item" key={item.cls}>
                <i
                  className={dotClassName(item.dotVariant)}
                  data-legend-class={item.cls}
                  style={dotStyle(item)}
                />
                <span data-i18n={item.labelKey}>{t(item.labelKey)}</span>
              </span>
            ))}
          </div>

          <div className="chp-legend-label" data-i18n="legend.statusLabel">
            {t("legend.statusLabel")}
          </div>
          <div className="chp-legend-grid">
            <span className="chp-legend-item">
              <i
                className="legend-dot"
                data-legend-status="stale"
                style={{ background: CANVAS_LEGEND_STATUS_COLORS.stale }}
              />
              <span data-i18n="legend.stale">{t("legend.stale")}</span>
            </span>
            <span className="chp-legend-item">
              <i
                className="legend-dot"
                data-legend-status="falsified"
                style={{ background: CANVAS_LEGEND_STATUS_COLORS.falsified }}
              />
              <span data-i18n="legend.falsified">{t("legend.falsified")}</span>
            </span>
            <span
              className="chp-legend-item"
              data-i18n-title="legend.whatIfTip"
              title={t("legend.whatIfTip")}
            >
              <i className="legend-dot legend-dot-whatif" data-legend-status="what-if" />
              <span data-i18n="legend.whatIf">{t("legend.whatIf")}</span>
            </span>
          </div>

          <div className="chp-legend-label" data-i18n="legend.edgesLabel">
            {t("legend.edgesLabel")}
          </div>
          <div className="chp-legend-grid">
            <span
              className="chp-legend-item"
              data-i18n-title={causes.tipKey}
              title={t(causes.tipKey)}
            >
              <svg
                className="legend-edge"
                data-legend-edge="causes"
                width="18"
                height="8"
                viewBox="0 0 18 8"
                fill="none"
                aria-hidden="true"
              >
                <defs>
                  <linearGradient
                    id="ks-legend-causes"
                    gradientUnits="userSpaceOnUse"
                    x1="1"
                    y1="4"
                    x2="16"
                    y2="4"
                  >
                    <stop offset="0" stopColor={causes.startColor} />
                    <stop offset="1" stopColor={causes.endColor} />
                  </linearGradient>
                </defs>
                <path
                  d="M1 4H16"
                  stroke="url(#ks-legend-causes)"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                />
                <path
                  d="M12 1.5L16 4L12 6.5"
                  stroke={causes.endColor}
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <span data-i18n={causes.labelKey}>{t(causes.labelKey)}</span>
            </span>

            <span className="chp-legend-item">
              <svg
                className="legend-edge"
                data-legend-edge="supports"
                width="18"
                height="8"
                viewBox="0 0 18 8"
                fill="none"
                aria-hidden="true"
              >
                <path d="M1 4H17" stroke={supports.stroke} strokeWidth="1.1" strokeLinecap="round" />
              </svg>
              <span data-i18n={supports.labelKey}>{t(supports.labelKey)}</span>
            </span>

            <span className="chp-legend-item">
              <svg
                className="legend-edge"
                data-legend-edge="depends_on"
                width="18"
                height="8"
                viewBox="0 0 18 8"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M1.5 4H16.5"
                  stroke={depends_on.stroke}
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeDasharray={depends_on.dashArray}
                />
              </svg>
              <span data-i18n={depends_on.labelKey}>{t(depends_on.labelKey)}</span>
            </span>

            <span className="chp-legend-item" data-i18n-title={links.tipKey} title={t(links.tipKey)}>
              <svg
                className="legend-edge"
                data-legend-edge="links"
                width="18"
                height="8"
                viewBox="0 0 18 8"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M1 4H17"
                  stroke={links.stroke}
                  strokeOpacity={links.strokeOpacity}
                  strokeWidth="1"
                />
              </svg>
              <span data-i18n={links.labelKey}>{t(links.labelKey)}</span>
            </span>

            <span className="chp-legend-item">
              <svg
                className="legend-edge"
                data-legend-edge="falsifies"
                width="18"
                height="8"
                viewBox="0 0 18 8"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M1 4H12"
                  stroke={falsifies.stroke}
                  strokeWidth="1.6"
                  strokeDasharray={falsifies.dashArray}
                />
                <path
                  d="M13 1.5L17.5 6.5M17.5 1.5L13 6.5"
                  stroke={falsifies.stroke}
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </svg>
              <span data-i18n={falsifies.labelKey}>{t(falsifies.labelKey)}</span>
            </span>

            <span className="chp-legend-item">
              <svg
                className="legend-edge"
                data-legend-edge="supersedes"
                width="18"
                height="8"
                viewBox="0 0 18 8"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M1 4H14.5"
                  stroke={supersedes.stroke}
                  strokeWidth="1.5"
                  strokeDasharray={supersedes.dashArray}
                />
                <path
                  d="M16 1V7"
                  stroke={supersedes.stroke}
                  strokeWidth="1.6"
                  strokeLinecap="round"
                />
              </svg>
              <span data-i18n={supersedes.labelKey}>{t(supersedes.labelKey)}</span>
            </span>
          </div>
        </div>
      </div>

      <div
        className={`chp-panel${activeTab === "controls" ? " active" : ""}`}
        id="canvas-help-panel-controls"
        role="tabpanel"
        aria-labelledby="canvas-help-tab-controls"
        hidden={activeTab !== "controls"}
      >
        <div className="chp-section">
          <div className="chp-title">
            <span data-i18n="help.controlsTitle">{t("help.controlsTitle")}</span>
            <span>Controls</span>
          </div>
          <div className="chp-rows">
            {CANVAS_HELP_CONTROL_ROWS.map((row) => (
              <div className="chp-row" key={row.labelKey}>
                <span data-i18n={row.labelKey}>{t(row.labelKey)}</span>
                <span className="chp-kbd" data-i18n={row.keyLabelKey}>
                  {t(row.keyLabelKey)}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="chp-section">
          <div className="chp-title">
            <span data-i18n="help.shortcutsTitle">{t("help.shortcutsTitle")}</span>
            <span>Shortcuts</span>
          </div>
          <div className="chp-rows">
            {CANVAS_HELP_SHORTCUT_ROWS.map((row) => (
              <div className="chp-row" key={row.labelKey}>
                <span data-i18n={row.labelKey}>{t(row.labelKey)}</span>
                <span className="chp-kbd">{row.kbd}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </>,
    container,
  );
}
