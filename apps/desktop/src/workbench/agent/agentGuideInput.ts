import { isImeKey } from "../core/keyboard.ts";
import { takeOverAgentGuide } from "./agentGuideStore.ts";

// Capture gestures before canvas controls consume them. Selection changes from
// the assistant, IPC snapshots and camera animation never synthesize gestures.
const navigationSurfaces = [
  "#ks-graph-pane", "#stage-mode-segmented", "#vault-file-list .tree-item",
  "#vault-file-list .chronicle-node-item", "#sidebar-panel-entities", "#agent-branch-bar",
  "#doc-whatif-sandbox-bar", "#source-manuscript-bar", "#cm6-editor-host",
  "#agent-chat-feed .ap-ref", "#agent-chat-feed [data-guide-open]",
  "#agent-context-bar .ap-ctx-chip",
].join(",");

export function wireAgentGuideInput(root: Document) {
  const gesture = (event: Event) => {
    const target = event.target as Element | null;
    if (!target?.closest?.(navigationSurfaces)) return;
    if (target.closest("#canvas-help-popover, #canvas-help-btn, #canvas-note-review, [data-ctx-remove]")) return;
    takeOverAgentGuide();
  };
  const key = (event: KeyboardEvent) => {
    if (isImeKey(event) || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Enter", " ", "Home", "End"].includes(event.key)) {
      gesture(event);
    }
  };
  root.addEventListener("pointerdown", gesture, true);
  root.addEventListener("wheel", gesture, { passive: true, capture: true });
  root.addEventListener("keydown", key, true);
  return () => {
    root.removeEventListener("pointerdown", gesture, true);
    root.removeEventListener("wheel", gesture, true);
    root.removeEventListener("keydown", key, true);
  };
}
