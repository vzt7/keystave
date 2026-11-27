// Agent reply rendering: model Markdown -> HTML that is safe to assign to `innerHTML`.
//
// Model output is untrusted (vault text and tool results can steer it), so only marked's own
// escaped output reaches the DOM. Raw HTML keeps just bare, attribute-free tags from a short
// allowlist (the embedded planner answers in that shape); everything else is shown as text.
// Images never render (their URL could exfiltrate context) and links never navigate the webview.
import { Marked, type Tokens } from "marked";

const ALLOWED_RAW_TAGS = new Set([
  "p",
  "br",
  "b",
  "strong",
  "i",
  "em",
  "s",
  "del",
  "code",
  "pre",
  "ul",
  "ol",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "hr",
  "sub",
  "sup",
]);
const BARE_TAG = /^<\/?([a-z][a-z0-9]*)\s*\/?>$/i;
const SAFE_LINK = /^(https?:|mailto:)/i;

function escapeText(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Keeps allowlisted bare tags and escapes every other `<...>` so it renders as text. */
function sanitizeRawHtml(html: string): string {
  return html.replace(/<[^<>]*>?/g, (tag) => {
    const bare = BARE_TAG.exec(tag);
    return bare && ALLOWED_RAW_TAGS.has(bare[1].toLowerCase()) ? tag : escapeText(tag);
  });
}

function renderModeDraftCardBlock(rawYaml: string): string {
  const escaped = escapeText(rawYaml.trimEnd());
  return [
    `<div class="ap-card ap-mode-draft-card" data-mode-draft-card="true">`,
    `  <div class="ap-card-head">`,
    `    <span class="ap-card-title"><span>Mode Vocabulary Draft</span></span>`,
    `    <span class="ap-card-meta">schema: 1</span>`,
    `  </div>`,
    `  <pre class="ap-diff ap-mode-draft-yaml" data-mode-yaml="true">${escaped}</pre>`,
    `  <div class="ap-mode-draft-preview" data-mode-draft-preview="true"></div>`,
    `  <div class="ap-card-actions ap-mode-draft-actions">`,
    `    <button type="button" class="ap-card-btn ghost" data-mode-draft-action="save-library"><span>Save to Library</span></button>`,
    `    <button type="button" class="ap-card-btn primary" data-mode-draft-action="apply-project"><span>Apply to Project</span></button>`,
    `  </div>`,
    `</div>`,
  ].join("");
}

const agentMarked = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    html({ text }: Tokens.HTML | Tokens.Tag) {
      return sanitizeRawHtml(text);
    },
    code({ text, lang }: Tokens.Code) {
      const normalizedLang = (lang ?? "").trim().toLowerCase();
      if (normalizedLang === "keystave-mode") {
        return renderModeDraftCardBlock(text);
      }
      const clsAttr = normalizedLang ? ` class="language-${escapeText(normalizedLang)}"` : "";
      const body = text.endsWith("\n") ? text : `${text}\n`;
      return `<pre><code${clsAttr}>${escapeText(body)}</code></pre>\n`;
    },
    link({ href, tokens }: Tokens.Link) {
      const text = this.parser.parseInline(tokens);
      return SAFE_LINK.test(href) ? `<span class="ap-link" title="${escapeText(href)}">${text}</span>` : text;
    },
    image({ text }: Tokens.Image) {
      return escapeText(text);
    },
  },
});

export function renderAgentMarkdown(markdown: string): string {
  if (!markdown.trim()) return "";
  return (agentMarked.parse(markdown, { async: false }) as string).trim();
}
