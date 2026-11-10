import { Icons } from "./icons.ts";
import type { PiToolTraceEntry } from "./piAgentRuntime.ts";

/**
 * Renders a collapsible `<pi-thinking-block>` following `@earendil-works/pi-web-ui`'s `ThinkingBlock` pattern.
 */
export function renderPiThinkingBlockHtml(
  thinkingText: string | undefined,
  lang: "zh" | "en",
  escapeHtml: (raw: string) => string,
): string {
  if (!thinkingText || !thinkingText.trim()) return "";
  const label = lang === "en" ? "Bi-Temporal Causal Reasoning" : "双时态因果推理链";
  return `<pi-thinking-block class="pi-thinking-block" data-pi-component="thinking-block">
    <details class="ap-thinking">
      <summary>${Icons.clock}<span>${escapeHtml(label)}</span></summary>
      <div class="ap-thinking-body">${escapeHtml(thinkingText)}</div>
    </details>
  </pi-thinking-block>`;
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
  const providerBadge = opts.providerUsed || "embedded-pi";
  const modelBadge = opts.modelUsed || "pi-bitemporal-local";

  return `<pi-tool-message class="pi-tool-message" data-pi-component="tool-message">
    <details class="ap-trace">
      <summary>
        ${Icons.activity}
        <span class="ap-trace-tools">${escapeHtml(opts.traceSummary ?? "")}</span>
        <span class="pi-provider-trace-tag">${escapeHtml(providerBadge)} · ${escapeHtml(modelBadge)}</span>
        <span class="ap-trace-ms">${opts.traceMs ?? 1}ms</span>
      </summary>
      <ul>${traces
        .map(
          (tr) =>
            `<li><code>${escapeHtml(tr.tool)}</code><span class="ap-trace-detail">${escapeHtml(tr.detail)}</span><span class="ap-trace-result">${escapeHtml(tr.result)}</span></li>`,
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
