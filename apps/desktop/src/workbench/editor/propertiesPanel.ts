// Frontmatter properties parser and state bridge for `<DocHeaderPropertiesIsland />`.
import { splitMarkdownFrontmatterAndBody } from "../../frontmatterParser.ts";
import { wb } from "../core/state.ts";
import { setDocPropertiesView } from "../drawer/drawerStore.ts";
import { renderSourceAndProvenanceBar } from "./sourceCitations.ts";

export function renderObsidianPropertiesPanel(fullMarkdown: string): string {
  const parsed = splitMarkdownFrontmatterAndBody(fullMarkdown);
  wb.currentRawFrontmatterBlock = parsed.rawFrontmatterBlock;
  wb.currentFrontmatterLineCount = parsed.frontmatterLineCount;

  const entries = Object.entries(parsed.properties).filter(([k]) => k !== "title");
  setDocPropertiesView({
    title: parsed.title,
    entries,
  });

  renderSourceAndProvenanceBar(parsed.properties);
  return parsed.bodyMarkdown;
}
