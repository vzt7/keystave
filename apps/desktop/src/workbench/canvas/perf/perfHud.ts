// Developer performance HUD (`#ks-perf-hud`), toggled by Cmd+Shift+P or `?perf=1`.
// Never added to static `index.html` (PIT-02); mounted dynamically on demand.

import {
  FRAME_PERF_PHASES,
  getFrameProfilerReport,
  isFrameProfilerEnabled,
  resetFrameProfiler,
  setFrameProfilerEnabled,
  type FrameProfilerReport,
} from "./frameProfiler.ts";

const PERF_HUD_STORAGE_KEY = "keystave_perf_hud_v1";
const HUD_REFRESH_INTERVAL_MS = 250;

let hudElement: HTMLElement | null = null;
let hudVisible = false;
let lastHudRefreshMs = 0;

export function shouldAutoEnablePerfHud(): boolean {
  try {
    if (typeof window !== "undefined") {
      if (window.location?.search?.includes("perf=1")) {
        return true;
      }
      if (window.localStorage?.getItem(PERF_HUD_STORAGE_KEY) === "1") {
        return true;
      }
    }
  } catch {
    // Ignore storage access errors
  }
  return false;
}

function statusDotColor(p95Ms: number): string {
  if (p95Ms <= 16.6) return "#34d399";
  if (p95Ms <= 25.0) return "#fbbf24";
  return "#f87171";
}

export function formatPerfHudReportHtml(report: FrameProfilerReport): string {
  const dotColor = statusDotColor(report.total.p95);
  const heapLabel = report.jsHeapUsedMb !== null ? `${report.jsHeapUsedMb.toFixed(1)} MB` : "n/a";
  const phaseRows = FRAME_PERF_PHASES.filter((p) => p !== "total")
    .map((phase) => {
      const stats = report.phases[phase];
      return `<div style="display:flex;justify-content:space-between;gap:12px;">
        <span style="color:rgba(226,232,240,0.68);">${phase}</span>
        <span>${stats.mean.toFixed(2)} / ${stats.p95.toFixed(2)} ms</span>
      </div>`;
    })
    .join("");

  return `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding-bottom:6px;margin-bottom:6px;border-bottom:1px solid rgba(255,255,255,0.08);">
      <div style="display:flex;align-items:center;gap:6px;font-weight:600;letter-spacing:0.04em;color:#f8fafc;">
        <span data-slot="badge-dot" style="width:5px;height:5px;border-radius:9999px;background:${dotColor};display:inline-block;"></span>
        <span>CANVAS PERF</span>
      </div>
      <span style="color:#e2e8f0;font-weight:600;">${report.fps.toFixed(1)} FPS (n=${report.sampleCount})</span>
    </div>
    <div style="display:flex;justify-content:space-between;gap:12px;margin-bottom:3px;">
      <span style="color:rgba(226,232,240,0.68);">frame (p50/p95/p99)</span>
      <span style="color:#f8fafc;">${report.total.p50.toFixed(2)} / ${report.total.p95.toFixed(2)} / ${report.total.p99.toFixed(2)} ms</span>
    </div>
    <div style="display:flex;justify-content:space-between;gap:12px;margin-bottom:3px;">
      <span style="color:rgba(226,232,240,0.68);">nodes / edges</span>
      <span>${report.visibleNodes}/${report.totalNodes} / ${report.visibleEdges}/${report.totalEdges}</span>
    </div>
    <div style="display:flex;justify-content:space-between;gap:12px;padding-bottom:6px;margin-bottom:6px;border-bottom:1px solid rgba(255,255,255,0.08);">
      <span style="color:rgba(226,232,240,0.68);">longtasks / heap</span>
      <span>${report.longTaskCount} (${report.longTaskMaxMs.toFixed(0)}ms) / ${heapLabel}</span>
    </div>
    <div style="display:flex;flex-direction:column;gap:2px;">
      ${phaseRows}
    </div>
  `.trim();
}

function ensureHudElement(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  if (hudElement && hudElement.isConnected) return hudElement;

  const host = document.getElementById("ks-graph-pane") ?? document.body;
  if (!host) return null;

  const el = document.createElement("aside");
  el.id = "ks-perf-hud";
  el.setAttribute("aria-label", "Canvas performance monitor");
  el.style.cssText = [
    "position:absolute",
    "top:52px",
    "right:14px",
    "z-index:60",
    "min-width:248px",
    "padding:10px 12px",
    "border-radius:8px",
    "border:1px solid rgba(255,255,255,0.12)",
    "background:rgba(12,14,19,0.92)",
    "color:#cbd5e1",
    "font-family:var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)",
    "font-size:11px",
    "line-height:1.45",
    "font-variant-numeric:tabular-nums",
    "pointer-events:none",
    "user-select:none",
    "box-shadow:0 8px 24px rgba(0,0,0,0.42)",
  ].join(";");
  host.appendChild(el);
  hudElement = el;
  return el;
}

export function setPerfHudVisible(visible: boolean): void {
  hudVisible = visible;
  if (visible) {
    setFrameProfilerEnabled(true);
    const el = ensureHudElement();
    if (el) {
      el.style.display = "block";
      el.innerHTML = formatPerfHudReportHtml(getFrameProfilerReport());
    }
  } else if (hudElement) {
    hudElement.style.display = "none";
  }
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      if (visible) {
        window.localStorage.setItem(PERF_HUD_STORAGE_KEY, "1");
      } else {
        window.localStorage.removeItem(PERF_HUD_STORAGE_KEY);
      }
    }
  } catch {
    // Ignore storage write errors
  }
}

export function togglePerfHud(): boolean {
  setPerfHudVisible(!hudVisible);
  return hudVisible;
}

export function tickPerfHudIfMounted(nowMs = performance.now()): void {
  if (!hudVisible || !isFrameProfilerEnabled()) return;
  if (nowMs - lastHudRefreshMs < HUD_REFRESH_INTERVAL_MS) return;
  lastHudRefreshMs = nowMs;
  const el = ensureHudElement();
  if (el) {
    el.innerHTML = formatPerfHudReportHtml(getFrameProfilerReport());
  }
}

export function wirePerfHudShortcut(): void {
  if (typeof window === "undefined") return;
  if (shouldAutoEnablePerfHud()) {
    resetFrameProfiler();
    setPerfHudVisible(true);
  }
  window.addEventListener("keydown", (ev) => {
    if ((ev.metaKey || ev.ctrlKey) && ev.shiftKey && ev.key.toLowerCase() === "p") {
      ev.preventDefault();
      togglePerfHud();
    }
  });
}
