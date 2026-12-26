import { useEffect } from "react";
import { useStore } from "zustand";
import { Button } from "#components/ui/button";
import { SEMANTIC_RECALL_PLUGIN_ID } from "../../plugins/semanticRecallPlugin.ts";
import {
  embeddingSetupStore,
  installEmbeddingModel,
  refreshEmbeddingSetup,
  revokeEmbeddingDownload,
} from "../agent/embeddingSetup.ts";
import { resolveI18nText } from "../core/i18n.ts";
import { isNativeTauriWindow } from "../core/ipc.ts";
import { readHostSemanticSettings } from "../core/semanticSourceConsent.ts";
import { wb } from "../core/state.ts";
import { pluginsSettingsStore } from "../settings/pluginManager.ts";

/** Settings and Auto-organize install files only. The guide can also opt into Chat and MCP. */
export function EmbeddingModelActions({
  lang, enablePlugin, manageDownloads = false,
}: {
  lang: "zh" | "en";
  enablePlugin: boolean;
  manageDownloads?: boolean;
}) {
  const { loaded, model, busy, error, allowed } = useStore(embeddingSetupStore);
  useStore(pluginsSettingsStore, s => s.revision);
  useEffect(() => { void refreshEmbeddingSetup(); }, []);

  const localEnabled = enablePlugin && wb.pluginHost?.getPlugin(SEMANTIC_RECALL_PLUGIN_ID)?.enabled &&
    readHostSemanticSettings(wb.pluginHost).provider === "builtin";
  const preview = !isNativeTauriWindow();
  const pending = busy || model === "downloading" || (!loaded && !error);
  const ready = model === "ready";
  const canEnable = !pending && ready && enablePlugin && !localEnabled;
  const canDownload = !pending && !ready;
  const canImport = !pending && (!ready || manageDownloads);
  const canRevoke = manageDownloads && allowed && !busy;
  const text = (key: string) => resolveI18nText(lang, key);
  const detail = preview ? "embedding.desktop"
    : model === "downloading" ? "embedding.downloading"
    : busy ? "embedding.working"
    : !loaded && !error ? "embedding.checking"
    : ready ? localEnabled ? "embedding.enabled" : "embedding.ready"
    : model === "offline" ? "embedding.offline"
    : "embedding.size";
  const downloadLabel = model === "offline"
    ? enablePlugin ? "embedding.retryEnable" : "embedding.retry"
    : enablePlugin ? "embedding.downloadEnable" : "embedding.download";

  return (
    <div className="ks-embedding-model" data-embedding-model-state={model}>
      <div className="ks-embedding-copy">
        <strong>{text("embedding.model")}</strong>
        {enablePlugin && !ready && <span>{text("embedding.recommended")}</span>}
        <div role="status">{text(detail)}</div>
      </div>
      {!preview && (canEnable || canImport || canRevoke) && (
        <div className="ks-embedding-actions">
          {canEnable && (
            <Button type="button" size="sm" variant="outline" data-embedding-action="cached"
              onClick={() => void installEmbeddingModel("cached", true)}>
              {text("embedding.enable")}
            </Button>
          )}
          {canDownload && (
            <Button type="button" size="sm" variant="outline" data-embedding-action="download"
              onClick={() => void installEmbeddingModel("download", enablePlugin)}>
              {text(downloadLabel)}
            </Button>
          )}
          {canImport && (
            <Button type="button" size="sm" variant="ghost" data-embedding-action="import"
              title={text("embedding.importHint")}
              onClick={() => void installEmbeddingModel("import", enablePlugin)}>
              {text(enablePlugin ? "embedding.importEnable" : "embedding.import")}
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
