import { useEffect } from "react";
import { useStore } from "zustand";
import { Button } from "#components/ui/button";
import {
  embeddingSetupStore,
  installEmbeddingModel,
  refreshEmbeddingSetup,
  revokeEmbeddingDownload,
} from "../agent/embeddingSetup.ts";
import { resolveI18nText } from "../core/i18n.ts";
import { isNativeTauriWindow } from "../core/ipc.ts";

/** Settings and Auto-organize install files only. The guide can also opt into Chat and MCP. */
export function EmbeddingModelActions({
  lang, manageDownloads = false, compact = false,
}: {
  lang: "zh" | "en";
  manageDownloads?: boolean;
  compact?: boolean;
}) {
  const { loaded, model, busy, error, allowed } = useStore(embeddingSetupStore);
  useEffect(() => { void refreshEmbeddingSetup(); }, []);

  const preview = !isNativeTauriWindow();
  const pending = busy || model === "downloading" || (!loaded && !error);
  const ready = model === "ready";
  const canDownload = !pending && !ready;
  const canImport = !pending && (!ready || manageDownloads);
  const canRevoke = manageDownloads && allowed && !busy;
  const text = (key: string) => resolveI18nText(lang, key);
  const detail = preview ? "embedding.desktop"
    : model === "downloading" ? "embedding.downloading"
    : busy ? "embedding.working"
    : !loaded && !error ? "embedding.checking"
    : ready ? "embedding.ready"
    : model === "offline" ? "embedding.offline"
    : "embedding.size";

  return (
    <div className="ks-embedding-model" data-embedding-model-state={model}>
      <div className="ks-embedding-copy">
        {compact && detail === "embedding.ready" ? (
          <div role="status" className="ks-org-model">
            <span className="ks-status-chip" data-tone="active" data-size="compact">{text("organizer.installed")}</span>
            <span>{text("organizer.offlineHint")}</span>
          </div>
        ) : <>
          {!compact && <strong>{text("embedding.model")}</strong>}
          {compact && canDownload && !preview && <div>{text("organizer.downloadHint")}</div>}
          <div role="status">{text(detail)}</div>
        </>}
      </div>
      {!preview && (canImport || canRevoke) && (
        <div className="ks-embedding-actions">
          {canDownload && (
            <Button type="button" size="sm" variant="outline" data-embedding-action="download"
              onClick={() => void installEmbeddingModel("download", false)}>
              {text(model === "offline" ? "embedding.retry" : "embedding.download")}
            </Button>
          )}
          {canImport && (
            <Button type="button" size="sm" variant="ghost" data-embedding-action="import"
              title={text("embedding.importHint")}
              onClick={() => void installEmbeddingModel("import", false)}>
              {text("embedding.import")}
            </Button>
          )}
          {canRevoke && (
            <Button type="button" size="sm" variant="ghost" data-embedding-action="revoke"
              title={text("embedding.revokeHint")} onClick={() => void revokeEmbeddingDownload()}>
              {text("embedding.revoke")}
            </Button>
          )}
        </div>
      )}
      {error && <div role="alert">{error}</div>}
    </div>
  );
}
