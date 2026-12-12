import { Icons } from "./icons.ts";
import type { PiToolTraceEntry } from "./piAgentRuntime.ts";

/** Returns the localized collapsible label for `<pi-thinking-block>`. */
export function formatPiThinkingLabel(lang: "zh" | "en", thinkingActive = false): string {
  if (thinkingActive) {
    return lang === "en" ? "Thinking…" : "思考中…";
  }
  return lang === "en" ? "Thinking" : "思考过程";
}

/**
 * Renders a collapsible `<pi-thinking-block>` following `@earendil-works/pi-web-ui`'s `ThinkingBlock` pattern.
 */
export function renderPiThinkingBlockHtml(
  thinkingText: string | undefined,
  lang: "zh" | "en",
  escapeHtml: (raw: string) => string,
  opts?: { thinkingActive?: boolean },
): string {
  if (!thinkingText || !thinkingText.trim()) return "";
  const thinkingActive = Boolean(opts?.thinkingActive);
  const label = formatPiThinkingLabel(lang, thinkingActive);
  return `<pi-thinking-block class="pi-thinking-block" data-pi-component="thinking-block"${thinkingActive ? ' data-thinking-active="true"' : ""}>
    <details class="ap-thinking">
      <summary>${Icons.sparkles}<span class="ap-thinking-label">${escapeHtml(label)}</span><span class="ap-thinking-chevron">${Icons.chevronDown}</span></summary>
      <div class="ap-thinking-body">${escapeHtml(thinkingText)}</div>
    </details>
  </pi-thinking-block>`;
}

const HIDDEN_INTERNAL_PROVIDERS: ReadonlySet<string> = new Set(["embedded-pi"]);
const HIDDEN_INTERNAL_MODELS: ReadonlySet<string> = new Set(["pi-bitemporal-local"]);

function sanitizeVisibleLabel(raw: string | undefined, hidden: ReadonlySet<string>): string {
  const trimmed = raw?.trim() ?? "";
  return !trimmed || hidden.has(trimmed) ? "" : trimmed;
}

/** Strips internal fallback provider identifiers so implementation details never reach the UI. */
export function sanitizeVisibleProviderLabel(provider?: string): string {
  return sanitizeVisibleLabel(provider, HIDDEN_INTERNAL_PROVIDERS);
}

/** Strips internal fallback model identifiers so implementation details never reach the UI. */
export function sanitizeVisibleModelLabel(model?: string): string {
  return sanitizeVisibleLabel(model, HIDDEN_INTERNAL_MODELS);
}

/**
 * Renders `<pi-tool-message>` trace foldout and provider telemetry header for an assistant turn.
 */
export function renderPiToolTraceBlockHtml(
  opts: {
    traces?: Array<Pick<PiToolTraceEntry, "tool" | "detail" | "result">>;
    traceSummary?: string;
    traceMs?: number;
    providerUsed?: string;
    modelUsed?: string;
  },
  escapeHtml: (raw: string) => string,
): string {
  const traces = opts.traces ?? [];
  if (traces.length === 0) return "";
  const traceSummary = opts.traceSummary?.trim() || traces.map((tr) => tr.tool).join(" → ");
  const providerTagText = [
    sanitizeVisibleProviderLabel(opts.providerUsed),
    sanitizeVisibleModelLabel(opts.modelUsed),
  ]
    .filter(Boolean)
    .join(" / ");
  const providerTagHtml = providerTagText
    ? `<span class="pi-provider-trace-tag">${escapeHtml(providerTagText)}</span>`
    : "";
  const durationHtml =
    typeof opts.traceMs === "number" && Number.isFinite(opts.traceMs) && opts.traceMs > 0
      ? `<span class="ap-trace-ms">${Math.round(opts.traceMs)}ms</span>`
      : "";

  return `<pi-tool-message class="pi-tool-message" data-pi-component="tool-message">
    <details class="ap-trace">
      <summary>
        ${Icons.activity}
        <span class="ap-trace-tools">${escapeHtml(traceSummary)}</span>
        ${providerTagHtml}
        ${durationHtml}
        <span class="ap-trace-chevron" aria-hidden="true">${Icons.chevronDown}</span>
      </summary>
      <ul class="ap-trace-body">${traces
        .map(
          (tr) =>
            `<li class="ap-trace-row"><code class="ap-trace-tool" title="${escapeHtml(tr.tool)}">${escapeHtml(tr.tool)}</code><span class="ap-trace-detail">${escapeHtml(tr.detail)}</span><span class="ap-trace-result">${escapeHtml(tr.result)}</span></li>`,
        )
        .join("")}</ul>
    </details>
  </pi-tool-message>`;
}

/**
 * Registers Light-DOM Custom Elements (`<pi-user-message>`, `<pi-assistant-message>`, `<pi-tool-message>`, `<pi-thinking-block>`)
 * when running in a browser environment.
 */
export function registerPiWebUiCustomElements(): void {
  if (typeof window === "undefined" || typeof customElements === "undefined") return;

  const defineLightTag = (tagName: string) => {
    if (customElements.get(tagName)) return;
    // Display comes from agent.css only (`pi-* { display: block }`, `.ap-msg` flex column with
    // its gap): an inline style here would beat `.ap-msg` and stack the reply, its cards and its
    // follow-ups with no spacing.
    class PiLightElement extends HTMLElement {}
    customElements.define(tagName, PiLightElement);
  };

  defineLightTag("pi-user-message");
  defineLightTag("pi-assistant-message");
  defineLightTag("pi-tool-message");
  defineLightTag("pi-thinking-block");
}
