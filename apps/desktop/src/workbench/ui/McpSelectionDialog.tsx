import { useLayoutEffect, useRef } from "react";
import { useStore } from "zustand";
import { Button } from "#components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "#components/ui/dialog";
import { Textarea } from "#components/ui/textarea";
import { nodeDetailStore } from "../canvas/detailCard/nodeDetailStore.ts";
import { isMcpSelectionCurrent, mcpProjectScopeConflict } from "../canvas/mcpSelection.ts";
import { dialogStore, type McpSelectionPreview } from "../core/dialogStore.ts";
import { t, tf } from "../core/i18n.ts";
import { wb } from "../core/state.ts";
import { CopyFeedback, useCopyFeedback } from "./CopyFeedback.tsx";
import { useHudStore } from "./useHudStore.ts";

export function McpSelectionDialog() {
  const preview = useStore(dialogStore, s => s.mcpSelection);
  return preview && <McpPreview preview={preview} />;
}

function McpPreview({ preview }: { preview: McpSelectionPreview }) {
  useHudStore(s => s.snapshot);
  useHudStore(s => s.lang);
  useStore(nodeDetailStore, s => s.selectedNodeIds);
  const current = isMcpSelectionCurrent(preview);
  const conflict = mcpProjectScopeConflict();
  const available = current && !conflict;
  const scope = wb.SNAP?.system_tray?.mcp_project_scope ?? wb.systemTrayUiState.mcpProjectScope;
  const { copy, copiedKind, pendingKind, manual } = useCopyFeedback(available ? preview : null);
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (manual?.canFocus) field.current?.select();
  }, [manual]);
  const close = () => dialogStore.setState({ mcpSelection: null });
  const copySelection = () => {
    // The selection and project can change between rendering and the click.
    if (!isMcpSelectionCurrent(preview) || mcpProjectScopeConflict()) return;
    void copy("mcp", preview.text);
  };
  return (
    <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent id="mcp-selection-dialog" className="max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("canvas.mcpSelectionTitle")}</DialogTitle>
          <DialogDescription>{t("canvas.mcpSelectionHint")}</DialogDescription>
        </DialogHeader>
        {available ? (
          <>
            <label className="grid min-w-0 gap-2 text-xs">
              {tf("canvas.mcpPreviewLabel", { n: preview.count, day: preview.day ?? t("timeline.liveHead") })}
              <Textarea
                id="mcp-selection-preview" ref={field} value={preview.text} readOnly spellCheck={false}
                className="h-[32vh] resize-none font-mono text-xs leading-relaxed"
              />
              {manual && <span role="alert">{t("copy.failed")}</span>}
            </label>
            <div className="grid gap-1 text-xs leading-relaxed text-muted-foreground">
              <span>{t(scope === "all" ? "canvas.mcpSelectionScopeAll" : "canvas.mcpSelectionScopeCurrent")}</span>
              <span>{t("canvas.mcpSelectionGuide")}</span>
            </div>
          </>
        ) : (
          <span role="alert" className="text-sm">{t(current ? "canvas.mcpScopeMismatch" : "canvas.mcpSelectionChanged")}</span>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={close}>{t("canvas.mcpClose")}</Button>
          <Button id="mcp-selection-copy" disabled={!available || !!pendingKind} onClick={copySelection}>
            <CopyFeedback icon copied={copiedKind === "mcp"} label={t("canvas.mcpCopy")} />
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
