// Frontmatter properties panel above the editor.
import { splitMarkdownFrontmatterAndBody } from "../../frontmatterParser.ts";
import { Icons } from "../../icons.ts";
import { escapeHtml } from "../core/dom.ts";
import { wb } from "../core/state.ts";
import { renderSourceAndProvenanceBar } from "./sourceCitations.ts";

export function renderObsidianPropertiesPanel(fullMarkdown: string) {
  const parsed = splitMarkdownFrontmatterAndBody(fullMarkdown);
  wb.currentRawFrontmatterBlock = parsed.rawFrontmatterBlock;
  wb.currentFrontmatterLineCount = parsed.frontmatterLineCount;

  const titleEl = document.getElementById("obs-doc-title");
  if (titleEl) {
    titleEl.textContent = parsed.title;
  }

  const propsGridEl = document.getElementById("obs-properties-grid");
  if (propsGridEl) {
    const entries = Object.entries(parsed.properties).filter(([k]) => k !== "title");
    if (entries.length === 0) {
      propsGridEl.innerHTML = "";
    } else {
      propsGridEl.innerHTML = entries
        .map(([key, val]) => {
          if (key === "tags" && Array.isArray(val)) {
            const tagsHtml = val
              .map((tagVal) => `<span class="obs-tag-pill">${escapeHtml(tagVal)}</span>`)
              .join("");
            return `<div class="obs-prop-row">
              <span class="obs-prop-key">${Icons.tag}<span>tags</span></span>
              <div class="obs-prop-val">${tagsHtml}</div>
            </div>`;
          }
          if (key === "status") {
            const s = String(val);
            return `<div class="obs-prop-row">
              <span class="obs-prop-key">${Icons.activity}<span>status</span></span>
              <div class="obs-prop-val"><span class="obs-status-badge obs-status-${escapeHtml(s)}"><i class="obs-status-dot"></i>${escapeHtml(s)}</span></div>
            </div>`;
          }
          if (key === "summary") {
            return `<div class="obs-prop-row obs-prop-summary-row">
              <span class="obs-prop-key">${Icons.alignLeft}<span>summary</span></span>
              <div class="obs-prop-val obs-prop-summary" title="${escapeHtml(String(val))}">${escapeHtml(String(val))}</div>
            </div>`;
          }
          return `<div class="obs-prop-row">
            <span class="obs-prop-key">${Icons.hash}<span>${escapeHtml(key)}</span></span>
            <div class="obs-prop-val obs-prop-mono">${escapeHtml(Array.isArray(val) ? val.join(", ") : val)}</div>
          </div>`;
        })
        .join("");
    }
  }

  const rawYamlPre = document.getElementById("obs-raw-yaml-pre");
  if (rawYamlPre) {
    rawYamlPre.textContent = parsed.rawFrontmatterBlock.trim();
    rawYamlPre.style.display =
      wb.showRawYamlDrawer && parsed.rawFrontmatterBlock ? "block" : "none";
  }

  renderSourceAndProvenanceBar(parsed.properties);

  return parsed.bodyMarkdown;
}
