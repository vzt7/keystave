// Selecting a node on the canvas and opening its source location.
import { callIpc } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import type { VaultFileEntry } from "../core/types.ts";
import { closeMutationDiffInDrawer } from "../drawer/mutationDiff.ts";
import { expandRightDrawer } from "../drawer/rightDrawer.ts";
import { jumpToEditorLine } from "../editor/editorCore.ts";
import { renderSourceAndProvenanceBar } from "../editor/sourceCitations.ts";
import { updateFloatingNodeInspector } from "../toolbar/toolbarUi.ts";
import { setSingleCanvasNodeSelection } from "./selection.ts";

export async function selectNodeOnCanvas(
  caseId: string,
  fileLineNumber: number,
  nodeId: string,
  expandImmediately = false,
  chainMode = false,
  preserveMultiSelect = false,
) {
  closeMutationDiffInDrawer();
  const cleanId = nodeId.replace(/^#/, "");
  if (preserveMultiSelect) {
    wb.focusedNodeId = cleanId;
    wb.focusedChainMode = wb.pinnedDetailNodeIds.size > 0;
  } else {
    setSingleCanvasNodeSelection(cleanId, chainMode);
  }

  if (wb.SNAP) {
    const targetFile = findVaultFileForCaseId(caseId);
    if (targetFile && targetFile.rel_path !== wb.SNAP.active_file_path) {
      await callIpc("open_markdown_file", { rel_path: targetFile.rel_path });
    }
  }

  if (expandImmediately) {
    expandRightDrawer();
  }
  jumpToEditorLine(fileLineNumber, nodeId, expandImmediately);
  renderSourceAndProvenanceBar();
  updateFloatingNodeInspector();
}

export async function jumpToNodeInProject(caseId: string, fileLineNumber: number, nodeId: string) {
  await selectNodeOnCanvas(caseId, fileLineNumber, nodeId, false);
}

export function findVaultFileForCaseId(caseId: string): VaultFileEntry | undefined {
  if (!wb.SNAP) return undefined;
  return (
    wb.SNAP.vault_files.find((f) => f.id === caseId) ??
    wb.SNAP.vault_files.find((f) => caseId.includes(f.id) || f.id.includes(caseId))
  );
}
