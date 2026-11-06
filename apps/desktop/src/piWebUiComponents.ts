import { Icons } from "./icons.ts";
import type { PiToolTraceEntry } from "./piAgentRuntime.ts";

export interface PiToolRenderContext {
  toolName: string;
  details: any;
  lang: "zh" | "en";
  escapeHtml: (raw: string) => string;
}

export type PiToolCardRenderer = (ctx: PiToolRenderContext) => string;

const toolRendererRegistry = new Map<string, PiToolCardRenderer>();

/**
 * Registers a custom tool renderer following the `@earendil-works/pi-web-ui` `registerToolRenderer` contract.
 */
export function registerToolRenderer(toolName: string, renderer: PiToolCardRenderer): void {
  toolRendererRegistry.set(toolName, renderer);
}

export function getToolRenderer(toolName: string): PiToolCardRenderer | undefined {
  return toolRendererRegistry.get(toolName);
}

export function renderRegisteredToolCards(
  toolDetails: Array<{ toolName: string; details: any }>,
  lang: "zh" | "en",
  escapeHtml: (raw: string) => string,
): string {
  return toolDetails
    .map((item) => {
      const renderer = toolRendererRegistry.get(item.toolName);
      if (!renderer || !item.details) return "";
      return renderer({
        toolName: item.toolName,
        details: item.details,
        lang,
        escapeHtml,
      });
    })
    .filter(Boolean)
    .join("");
}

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

// Register default Keystave Bi-Temporal Tool Renderers
registerToolRenderer("keystave_upsert", ({ details, lang, escapeHtml }) => {
  if (details?.kind !== "upsert_diff" && details?.kind !== "write_diff") return "";
  const file = details.diffFile || details.filePath || "cases/active.md";
  const line = details.diffLine || details.diffCode || "";
  if (!line) return "";
  return `<div class="ap-card tone-gold" data-pi-tool-renderer="keystave_upsert">
    <div class="ap-card-head">
      <span class="ap-card-title">${Icons.edit}<span>${escapeHtml(file)}</span></span>
      <span class="ap-card-meta">${lang === "en" ? "Lossless AST Weave · SQLite <5ms" : "AST 无损织入 · SQLite <5ms"}</span>
    </div>
    <pre class="ap-diff">${escapeHtml(line)}</pre>
  </div>`;
});

registerToolRenderer("keystave_branch_what_if", ({ details, lang, escapeHtml }) => {
  if (details?.kind !== "what_if_proposal" || !details.branchSlug) return "";
  const slug = details.branchSlug.startsWith("what-if/")
    ? details.branchSlug
    : `what-if/${details.branchSlug}`;
  return `<div class="ap-card tone-indigo" data-pi-tool-renderer="keystave_branch_what_if">
    <div class="ap-card-head">
      <span class="ap-card-title">${Icons.gitBranch}<span>${lang === "en" ? "What-If proposal" : "What-If 分支提案"}</span></span>
      <span class="ap-card-meta">${escapeHtml(slug)}</span>
    </div>
    <div class="ap-card-body">${escapeHtml(details.whatIfHypothesis || "")}</div>
  </div>`;
});

registerToolRenderer("keystave_distill_principle", ({ details, lang, escapeHtml }) => {
  if (details?.kind !== "principle_draft" || !details.principleTitle) return "";
  return `<div class="ap-card tone-emerald" data-pi-tool-renderer="keystave_distill_principle">
    <div class="ap-card-head">
      <span class="ap-card-title">${Icons.scale}<span>${lang === "en" ? "Principle draft" : "原则草案"}</span></span>
      <span class="ap-card-meta">principles/core-principles.md</span>
    </div>
    <div class="ap-card-body">${escapeHtml(details.principleTitle)}: ${escapeHtml(details.principleContent || "")}</div>
  </div>`;
});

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
