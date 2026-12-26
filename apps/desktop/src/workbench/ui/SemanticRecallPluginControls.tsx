import { useCallback, useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import {
  SEMANTIC_RECALL_PLUGIN_ID,
  toSemanticSettingsOverride,
} from "../../pluginSystem.ts";
import { embeddingSetupStore, refreshEmbeddingSetup } from "../agent/embeddingSetup.ts";
import { showToast } from "../core/dom.ts";
import { resolveI18nText } from "../core/i18n.ts";
import { callIpcResult } from "../core/ipc.ts";
import type {
  SemanticRecallStatusResult,
  SemanticRecallTestResult,
} from "../core/ipcContracts.ts";
import { projectScope } from "../core/projectScope.ts";
import { readHostSemanticSettings } from "../core/semanticSourceConsent.ts";
import { wb } from "../core/state.ts";
import { renderSettingsPluginsManager } from "../settings/pluginManager.ts";
import { EmbeddingModelActions } from "./EmbeddingModelActions.tsx";
import { useHudStore } from "./useHudStore.ts";

export interface SemanticRecallPluginControlsProps {
  lang: "zh" | "en";
  enabled: boolean;
  settingsRevision: number;
  onBeforeAction?: () => boolean | void;
}

function isLoopbackUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (/[\u0000-\u001f\u007f-\u009f\s?#\\@]/.test(trimmed)) return false;
  if (!/^https?:\/\/[^/]/i.test(trimmed)) return false;
  if (/^https?:\/\/(?:\[[^\]]+\]|[^/:]+):(?:\/|$)/i.test(trimmed)) return false;
  const authority = trimmed.replace(/^https?:\/\//i, "").split("/")[0] ?? "";
  if (/[<>"^`{|}%]/.test(authority)) return false;
  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.username ||
      parsed.password ||
      parsed.port === "0"
    ) {
      return false;
    }
    const rawHost = authority.startsWith("[")
      ? parsed.hostname.toLowerCase()
      : authority.replace(/:\d+$/, "").toLowerCase();
    return rawHost === "127.0.0.1" || rawHost === "localhost" || rawHost === "::1" || rawHost === "[::1]";
  } catch {
    return false;
  }
}

function readCurrentSemanticSettings() {
  return readHostSemanticSettings(wb.pluginHost, wb.SNAP?.active_project_root);
}

function keySourceLabel(source: string, zh: boolean): string {
  switch (source) {
    case "local":
      return zh ? "本地离线" : "Local offline";
    case "dedicated_secret":
      return zh ? "已存独立密钥" : "Dedicated secret saved";
    case "byok_reused":
      return zh ? "复用 BYOK 密钥" : "Reusing BYOK key";
    case "env":
      return zh ? "环境变量密钥" : "Env var key";
    default:
      return zh ? "未配置密钥" : "No API key";
  }
}

export function SemanticRecallPluginControls({
  lang,
  enabled,
  settingsRevision,
  onBeforeAction,
}: SemanticRecallPluginControlsProps) {
  const zh = lang === "zh";
  const settings = readCurrentSemanticSettings();
  const builtin = settings.provider === "builtin";
  const isOpenAi = settings.provider === "openai_compat";
  const isLocalOllama = !isOpenAi && isLoopbackUrl(settings.baseUrl);
  const sourcePrivacyNote = !settings.indexSources
    ? zh ? "当前项目未开启 sources/ 自由笔记索引。" : "The sources/ index is off for this project."
    : builtin
      ? zh
        ? "本项目的 sources/ 笔记在本机分段索引。外部接口需要单独授权。"
        : "This project’s sources/ notes are indexed on this device. External endpoints require separate permission."
      : zh
        ? "本项目的 sources/ 笔记会分段发送至 Embedding 接口，引用保留文件路径和行号。"
        : "This project’s sources/ notes are sent in chunks to the Embedding endpoint. Citations retain file paths and line numbers.";
  const activeProjectId = useHudStore((s) => s.snapshot?.active_project_id ?? "");
  const sceneRev = useHudStore((s) => s.snapshot?.revisions?.scene ?? 0);

  const filesRev = useHudStore((s) => s.snapshot?.revisions?.files ?? 0);
  const [lastStatus, setStatus] = useState<SemanticRecallStatusResult | null>(null);
  const status = lastStatus?.provider === settings.provider && lastStatus.model === settings.model
    ? lastStatus
    : null;
  const model = useStore(embeddingSetupStore, s => s.model);
  const busy = useStore(embeddingSetupStore, s => s.busy);
  const downloading = builtin && (model === "downloading" || busy);
  const needsModel = builtin && (model !== "ready" || busy);
  const [testResult, setTestResult] = useState<SemanticRecallTestResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [savingKey, setSavingKey] = useState(false);
  const [draftApiKey, setDraftApiKey] = useState("");
  const mountedRef = useRef(true);
  const statusReqSeqRef = useRef(0);
  const testReqSeqRef = useRef(0);
  const lastImmediateKeyRef = useRef("");
  const prevProjectIdRef = useRef(activeProjectId);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refreshStatus = useCallback(async () => {
    const reqSeq = ++statusReqSeqRef.current;
    try {
      await wb.pluginHost?.flushPersistence?.();
      const cur = readCurrentSemanticSettings();
      const res = await callIpcResult("semantic_recall_status", {
        settings_override: toSemanticSettingsOverride(cur, enabled),
      });
      if (!mountedRef.current || reqSeq !== statusReqSeqRef.current) return;
      if (!res.error && res.result && typeof res.result === "object") {
        setStatus(res.result);
        if (cur.provider === "builtin" && res.result.model_state &&
            res.result.model_state !== embeddingSetupStore.getState().model) {
          void refreshEmbeddingSetup();
        }
      }
    } catch {
      // Ignore in non-host environments
    }
  }, [enabled]);

  useEffect(() => {
    if (prevProjectIdRef.current !== activeProjectId) {
      prevProjectIdRef.current = activeProjectId;
      setStatus(null);
    }
  }, [activeProjectId]);

  useEffect(() => {
    if (!isOpenAi) setDraftApiKey("");
  }, [isOpenAi]);

  useEffect(() => {
    testReqSeqRef.current += 1;
    setTestResult(null);
  }, [
    activeProjectId,
    settings.provider,
    settings.baseUrl,
    settings.model,
    settings.reuseByokKey,
    settings.apiKeyEnv,
  ]);

  useEffect(() => {
    const immediateKey = `${activeProjectId}|${sceneRev}|${filesRev}|${enabled ? 1 : 0}`;
    if (lastImmediateKeyRef.current !== immediateKey) {
      lastImmediateKeyRef.current = immediateKey;
      void refreshStatus();
      return;
    }
    const timer = window.setTimeout(() => {
      void refreshStatus();
    }, 200);
    return () => window.clearTimeout(timer);
  }, [
    refreshStatus,
    activeProjectId,
    sceneRev,
    filesRev,
    enabled,
    settingsRevision,
    model,
    busy,
    settings.provider,
    settings.baseUrl,
    settings.model,
    settings.reuseByokKey,
    settings.apiKeyEnv,
  ]);

  const pollStatus = Boolean(status?.indexing_in_progress || downloading || (builtin && testing));
  useEffect(() => {
    if (!pollStatus) return;
    const timer = window.setInterval(() => {
      void refreshStatus();
    }, 1200);
    return () => window.clearInterval(timer);
  }, [pollStatus, refreshStatus]);

  const recoverIfCircuitBroken = async () => {
    if (wb.pluginHost?.getPlugin(SEMANTIC_RECALL_PLUGIN_ID)?.state === "circuit-broken") {
      await wb.pluginHost.reloadPlugin(SEMANTIC_RECALL_PLUGIN_ID);
      renderSettingsPluginsManager();
    }
  };

  const handleSaveApiKey = async () => {
    const origin = projectScope(wb.SNAP);
    const key = draftApiKey.trim();
    if (!key) return;
    if (onBeforeAction?.() === false) return;
    setSavingKey(true);
    try {
      await wb.pluginHost?.flushPersistence?.();
      const cur = readCurrentSemanticSettings();
      if (cur.provider !== "openai_compat") return;
      const res = await callIpcResult("semantic_recall_set_api_key", {
        api_key: key,
        base_url: cur.baseUrl,
      }, origin);
      if (!mountedRef.current) return;
      if (res.error) {
        showToast(res.error, "ERROR");
      } else {
        setDraftApiKey("");
        showToast(
          zh ? "Embedding 密钥已加密保存至宿主机密钥库" : "Embedding API key saved to host secret store",
          "PLUGIN",
        );
        await refreshStatus();
      }
    } finally {
      if (mountedRef.current) setSavingKey(false);
    }
  };

  const handleClearApiKey = async () => {
    setSavingKey(true);
    try {
      const res = await callIpcResult("semantic_recall_set_api_key", { api_key: "" });
      if (!mountedRef.current) return;
      if (res.error) {
        showToast(res.error, "ERROR");
      } else {
        setDraftApiKey("");
        showToast(zh ? "已清除独立 Embedding 密钥" : "Cleared dedicated embedding API key", "PLUGIN");
        await refreshStatus();
      }
    } finally {
      if (mountedRef.current) setSavingKey(false);
    }
  };

  const handleTestConnection = async () => {
    if (onBeforeAction?.() === false) return;
    const reqSeq = ++testReqSeqRef.current;
    setTesting(true);
    setTestResult(null);
    try {
      await wb.pluginHost?.flushPersistence?.();
      const cur = readCurrentSemanticSettings();
      const res = await callIpcResult("semantic_recall_test", {
        settings_override: toSemanticSettingsOverride(cur, enabled),
        ...(cur.provider === "openai_compat" && draftApiKey.trim() ? { draft_api_key: draftApiKey.trim() } : {}),
      });
      if (!mountedRef.current || reqSeq !== testReqSeqRef.current) return;
      if (res.error) {
        setTestResult({
          ok: false,
          provider: cur.provider,
          model: cur.model,
          dims: 0,
          latency_ms: 0,
          message: res.error,
        });
      } else if (res.result && typeof res.result === "object") {
        const parsed = res.result;
        setTestResult(parsed);
        if (parsed.ok) {
          await recoverIfCircuitBroken();
        }
      }
      await refreshStatus();
    } finally {
      if (mountedRef.current) setTesting(false);
    }
  };

  const handleSync = async (forceRebuild: boolean) => {
    const origin = projectScope(wb.SNAP);
    if (onBeforeAction?.() === false) return;
    // Committing a new endpoint can pause the plugin.
    if (!wb.pluginHost?.getPlugin(SEMANTIC_RECALL_PLUGIN_ID)?.enabled) return;
    setSyncing(true);
    try {
      await wb.pluginHost?.flushPersistence?.();
      const syncSeq = ++statusReqSeqRef.current;
      const cur = readCurrentSemanticSettings();
      const res = await callIpcResult("semantic_recall_sync", {
        force_rebuild: forceRebuild,
        wait: false,
        settings_override: toSemanticSettingsOverride(cur, enabled),
      }, origin);
      if (!mountedRef.current) return;
      if (res.error) {
        showToast(res.error, "ERROR");
      } else {
        if (syncSeq === statusReqSeqRef.current && res.result && "indexing_in_progress" in res.result) {
          setStatus(res.result);
        if (cur.provider === "builtin" && res.result.model_state &&
            res.result.model_state !== embeddingSetupStore.getState().model) {
          void refreshEmbeddingSetup();
        }
        } else {
          void refreshStatus();
        }
        await recoverIfCircuitBroken();
        showToast(
          forceRebuild
            ? zh
              ? "已启动后台全量向量重建"
              : "Started background full vector rebuild"
            : zh
              ? "已启动后台增量向量索引"
              : "Started background incremental vector sync",
          "PLUGIN",
        );
      }
    } finally {
      if (mountedRef.current) setSyncing(false);
    }
  };

  const dotLevel = status?.last_error || status?.model_state === "offline"
    ? "critical"
    : status?.indexing_in_progress || downloading
      ? "warning"
      : status && status.total_nodes > 0 && status.indexed_nodes >= status.total_nodes
        ? "healthy"
        : undefined;

  const recommendedScore = status?.recommended_min_score;
  const statusText = status
    ? status.indexing_in_progress
      ? zh
        ? `向量索引同步中… (${status.indexed_nodes} / ${status.total_nodes})`
        : `Indexing vectors... (${status.indexed_nodes} / ${status.total_nodes})`
      : zh
        ? `已索引 ${status.indexed_nodes} / ${status.total_nodes} 节点 · ${status.model}${status.dims > 0 ? ` (${status.dims}维)` : ""}`
        : `Indexed ${status.indexed_nodes} / ${status.total_nodes} nodes · ${status.model}${status.dims > 0 ? ` (${status.dims}d)` : ""}`
    : zh
      ? `模型 ${settings.model} · 等待检测状态`
      : `Model ${settings.model} · checking status`;

  return (
    <div className="ks-semantic-controls" data-semantic-recall-controls="true">
      {builtin && <EmbeddingModelActions lang={lang} enablePlugin={false} manageDownloads />}
      <div className="ks-semantic-privacy-note" data-semantic-privacy-provider={settings.provider}>
        {builtin ? (
          <span data-semantic-model-state={model}>
            {zh
              ? "本地 E5 在本机计算向量，无需密钥。Chat 和自动整理仍会使用各自配置的语言模型。"
              : "Local E5 computes embeddings on this device without an API key. Chat and Auto-organize still use your configured language model."}
          </span>
        ) : isOpenAi
          ? zh
            ? "隐私说明：开启后节点标题、标签与正文会发送至所选 Embedding 接口以生成向量，向量本身保存在本地 .keystave/vectors.sqlite。"
            : "Privacy: node titles, tags, and text are sent to the configured Embedding endpoint to compute local vectors in .keystave/vectors.sqlite."
          : isLocalOllama
            ? zh
              ? `本地离线计算，节点正文不出本机。若尚未拉取模型，请先运行：ollama pull ${settings.model}`
              : `Local offline embeddings; node text never leaves this machine. Pull once via: ollama pull ${settings.model}`
            : zh
              ? `远程 Ollama 服务：节点标题、标签与正文会发送至 ${settings.baseUrl} 以计算向量，向量保存在本地 .keystave/vectors.sqlite。`
              : `Remote Ollama host: node titles, tags, and text will be sent to ${settings.baseUrl} to compute local vectors in .keystave/vectors.sqlite.`}
        <br />
        {sourcePrivacyNote}
      </div>

      {isOpenAi ? (
        <div className="ks-semantic-key-row" data-semantic-key-row="true">
          <span className="ks-semantic-key-label">
            {zh ? "独立 Embedding 密钥" : "Dedicated Embedding Key"}
          </span>
          <input
            type="password"
            className="ks-input ks-semantic-key-input"
            data-semantic-api-key-input="true"
            autoComplete="off"
            spellCheck={false}
            value={draftApiKey}
            placeholder={
              status?.has_embedding_api_key
                ? zh
                  ? "已加密保存（输入新密钥可覆盖）"
                  : "Saved encrypted (enter new key to replace)"
                : zh
                  ? "留空则按需复用 BYOK / 环境变量"
                  : "Leave blank to reuse BYOK / env var"
            }
            onChange={(ev) => setDraftApiKey(ev.target.value)}
          />
          <button
            type="button"
            className="ks-btn plugin-ctrl-btn"
            data-semantic-save-key-btn="true"
            disabled={savingKey || !draftApiKey.trim()}
            onClick={() => void handleSaveApiKey()}
          >
            {zh ? "保存密钥" : "Save Key"}
          </button>
          {status?.has_embedding_api_key ? (
            <button
              type="button"
              className="ks-btn ks-settings-ghost-btn plugin-ctrl-btn"
              data-semantic-clear-key-btn="true"
              disabled={savingKey}
              onClick={() => void handleClearApiKey()}
            >
              {zh ? "清除" : "Clear"}
            </button>
          ) : null}
          {status ? (
            <span className="ks-semantic-key-badge" data-semantic-key-source={status.effective_key_source}>
              {keySourceLabel(status.effective_key_source, zh)}
            </span>
          ) : null}
        </div>
      ) : null}

      <div className="ks-semantic-status-bar">
        <div className="ks-semantic-status-summary">
          <span
            className={`ks-plugin-status-dot ${dotLevel === "critical" ? "error" : dotLevel === "healthy" ? "active" : dotLevel === "warning" ? "standby" : "disabled"}`}
            data-slot="badge-dot"
            data-level={dotLevel}
          />
          <span className="ks-semantic-status-text" data-semantic-status-text="true">
            {statusText}
            {recommendedScore !== undefined
              ? zh
                ? ` · 推荐阈值 ${recommendedScore.toFixed(2)}`
                : ` · Recommended score ${recommendedScore.toFixed(2)}`
              : null}
          </span>
        </div>

        <div className="ks-semantic-actions">
          <button
            type="button"
            className="ks-btn plugin-ctrl-btn"
            data-semantic-test-btn="true"
            disabled={testing || needsModel}
            onClick={() => void handleTestConnection()}
          >
            {testing ? zh ? "测试中…" : "Testing…"
              : builtin ? zh ? "测试模型" : "Test model"
              : zh ? "测试连接" : "Test Connection"}
          </button>
          <button
            type="button"
            className="ks-btn plugin-ctrl-btn"
            data-semantic-sync-btn="true"
            disabled={!enabled || !activeProjectId || syncing || needsModel || status?.indexing_in_progress === true}
            onClick={() => void handleSync(false)}
          >
            {zh ? "增量索引" : "Sync Vectors"}
          </button>
          <button
            type="button"
            className="ks-btn ks-settings-ghost-btn plugin-ctrl-btn"
            data-semantic-rebuild-btn="true"
            disabled={!enabled || !activeProjectId || syncing || needsModel || status?.indexing_in_progress === true}
            onClick={() => void handleSync(true)}
          >
            {zh ? "重建索引" : "Rebuild"}
          </button>
        </div>
      </div>

      {testResult ? (
        <div
          className={`ks-semantic-feedback ${testResult.ok ? "is-ok" : "is-error"}`}
          data-semantic-test-result={testResult.ok ? "ok" : "error"}
        >
          <div>
            {testResult.ok
              ? zh
                ? `测试成功 · ${testResult.model}（${testResult.dims} 维，${testResult.latency_ms}ms）`
                : `Test passed · ${testResult.model} (${testResult.dims}d, ${testResult.latency_ms}ms)`
              : testResult.message}
          </div>
          {testResult.hint ? <div className="ks-semantic-feedback-hint">{testResult.hint}</div> : null}
        </div>
      ) : null}

      {!builtin && (
        <details className="ks-plugin-slots-details">
          <summary className="ks-plugin-slots-summary">
            {resolveI18nText(lang, "embedding.manageLocal")} <Icon name="chevronDown" className="size-3" />
          </summary>
          <EmbeddingModelActions lang={lang} enablePlugin={false} manageDownloads />
        </details>
      )}

      {status?.last_error ? (
        <div className="ks-semantic-feedback is-error" data-semantic-last-error="true">
          {status.last_error}
        </div>
      ) : null}
    </div>
  );
}
