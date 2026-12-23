import { useCallback, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import {
  SEMANTIC_DEFAULT_OLLAMA_MODEL,
  SEMANTIC_DEFAULT_OLLAMA_URL,
  SEMANTIC_DEFAULT_OPENAI_MODEL,
  SEMANTIC_DEFAULT_OPENAI_URL,
  SEMANTIC_RECALL_PLUGIN_ID,
  resolveLocalizedText,
} from "../../pluginSystem.ts";
import { showToast } from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { isImeKey } from "../core/keyboard.ts";
import { openActionConfirmModal } from "../core/modals.ts";
import { projectScope } from "../core/projectScope.ts";
import {
  grantSemanticSourceIndexConsent,
  hasSemanticSourceIndexConsent,
} from "../core/semanticSourceConsent.ts";
import { wb } from "../core/state.ts";
import {
  pluginsSettingsStore,
  renderSettingsPluginsManager,
} from "../settings/pluginManager.ts";
import { SemanticRecallPluginControls } from "./SemanticRecallPluginControls.tsx";
import { useHudStore } from "./useHudStore.ts";

const SEMANTIC_API_KEY_ENV_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

function isValidSemanticBaseUrlDraft(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (/[\u0000-\u001f\u007f-\u009f\s?#\\@]/.test(trimmed)) return false;
  if (!/^https?:\/\/[^/]/i.test(trimmed)) return false;
  if (/^https?:\/\/(?:\[[^\]]+\]|[^/:]+):(?:\/|$)/i.test(trimmed)) return false;
  const authority = trimmed.replace(/^https?:\/\//i, "").split("/")[0] ?? "";
  if (/[<>"^`{|}%]/.test(authority)) return false;
  try {
    const parsed = new URL(trimmed);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      !parsed.username &&
      !parsed.password &&
      parsed.hostname.length > 0 &&
      parsed.port !== "0"
    );
  } catch {
    return false;
  }
}

export function SettingsPluginsIsland({
  inline = false,
  container,
}: {
  inline?: boolean;
  container?: HTMLElement | null;
}) {
  const hudLang = useHudStore((s) => s.lang);
  const settingsRevision = useStore(pluginsSettingsStore, (s) => s.revision);
  const lang = wb.currentLang === "en" ? "en" : hudLang === "en" ? "en" : "zh";
  const zh = lang === "zh";
  const [semanticDrafts, setSemanticDrafts] = useState<Record<string, string>>({});
  const semanticDraftsRef = useRef<Record<string, string>>({});
  const [expandedPlugins, setExpandedPlugins] = useState<Record<string, boolean>>({});

  const updateSemanticDraft = useCallback((key: string, value: string | undefined) => {
    const next = { ...semanticDraftsRef.current };
    if (value === undefined) {
      delete next[key];
    } else {
      next[key] = value;
    }
    semanticDraftsRef.current = next;
    setSemanticDrafts(next);
  }, []);

  const clearAllSemanticDrafts = useCallback(() => {
    semanticDraftsRef.current = {};
    setSemanticDrafts({});
  }, []);

  const handleSettingChange = useCallback(
    (pid: string, key: string, value: boolean | number | string): boolean => {
      if (!wb.pluginHost) return false;
      if (pid === SEMANTIC_RECALL_PLUGIN_ID && key === "provider") {
        clearAllSemanticDrafts();
        const nextProvider = value === "openai_compat" ? "openai_compat" : "ollama";
        const curUrl = String(
          wb.pluginHost.getPluginSetting(pid, "baseUrl", SEMANTIC_DEFAULT_OLLAMA_URL),
        ).trim();
        const curModel = String(
          wb.pluginHost.getPluginSetting(pid, "model", SEMANTIC_DEFAULT_OLLAMA_MODEL),
        ).trim();
        wb.pluginHost.setPluginSetting(pid, key, nextProvider);
        if (
          !curUrl ||
          curUrl === SEMANTIC_DEFAULT_OLLAMA_URL ||
          curUrl === SEMANTIC_DEFAULT_OPENAI_URL
        ) {
          wb.pluginHost.setPluginSetting(
            pid,
            "baseUrl",
            nextProvider === "openai_compat"
              ? SEMANTIC_DEFAULT_OPENAI_URL
              : SEMANTIC_DEFAULT_OLLAMA_URL,
          );
        }
        if (
          !curModel ||
          curModel === SEMANTIC_DEFAULT_OLLAMA_MODEL ||
          curModel === SEMANTIC_DEFAULT_OPENAI_MODEL
        ) {
          wb.pluginHost.setPluginSetting(
            pid,
            "model",
            nextProvider === "openai_compat"
              ? SEMANTIC_DEFAULT_OPENAI_MODEL
              : SEMANTIC_DEFAULT_OLLAMA_MODEL,
          );
        }
        renderSettingsPluginsManager();
        return true;
      }
      if (pid === SEMANTIC_RECALL_PLUGIN_ID && key === "baseUrl") {
        const trimmed = String(value ?? "").trim();
        if (!isValidSemanticBaseUrlDraft(trimmed)) {
          showToast(
            zh
              ? "接口地址必须是合法的 http(s):// URL，且不得包含用户名/密码、空格或查询参数"
              : "Base URL must be a valid http(s):// URL without credentials, whitespace, or query strings",
            "ERROR",
          );
          return false;
        }
        wb.pluginHost.setPluginSetting(pid, key, trimmed);
        renderSettingsPluginsManager();
        return true;
      }
      if (pid === SEMANTIC_RECALL_PLUGIN_ID && key === "apiKeyEnv") {
        const trimmed = String(value ?? "").trim();
        if (trimmed.length > 0 && !SEMANTIC_API_KEY_ENV_RE.test(trimmed)) {
          showToast(
            zh
              ? "环境变量名仅支持字母、数字与下划线；请勿在此粘贴密钥，请使用下方「独立 Embedding 密钥」"
              : "Env var name may only use letters, digits, and underscores; paste raw API keys into Dedicated Embedding Key below",
            "ERROR",
          );
          return false;
        }
        wb.pluginHost.setPluginSetting(pid, key, trimmed);
        renderSettingsPluginsManager();
        return true;
      }
      if (pid === SEMANTIC_RECALL_PLUGIN_ID && key === "indexSources") {
        const enable = Boolean(value);
        if (!enable) {
          wb.pluginHost.setPluginSetting(pid, key, false, { scope: "project" });
          renderSettingsPluginsManager();
          return true;
        }
        const scope = projectScope(wb.SNAP);
        if (!scope.project_id || !scope.project_root) {
          showToast(
            zh ? "请先打开项目，再启用 sources/ 自由笔记索引" : "Open a project before enabling the sources/ chunk index",
            "ERROR",
          );
          return false;
        }
        if (hasSemanticSourceIndexConsent(wb.pluginHost, scope.project_root)) {
          wb.pluginHost.setPluginSetting(pid, key, true, { scope: "project" });
          renderSettingsPluginsManager();
          return true;
        }
        openActionConfirmModal({
          scope,
          actionKey: `semantic-source-index-consent::${scope.project_id}`,
          tone: "warning",
          title: zh ? "确认索引 sources/ 自由笔记" : "Confirm sources/ note indexing",
          description: zh
            ? "开启后，sources/ 下的笔记内容会发送到当前 Embedding 接口生成向量。项目本地只保存向量缓存，召回结果保留文件路径和行号。"
            : "When enabled, note text under sources/ is sent to the configured Embedding endpoint to create vectors. The local project index keeps vectors only, and recall results retain file paths and line ranges.",
          targetBadge: "sources/",
          confirmLabel: zh ? "确认并启用" : "Confirm and enable",
          cancelLabel: zh ? "暂不启用" : "Keep disabled",
          onConfirm: async () => {
            if (
              !wb.pluginHost ||
              !(await grantSemanticSourceIndexConsent(wb.pluginHost, scope.project_root))
            ) {
              return;
            }
            // Persist the host-only consent before the project override. Rust gates the latter
            // on the global marker, so this ordering avoids a scheduler race during first enable.
            await wb.pluginHost.flushPersistence?.();
            wb.pluginHost.setPluginSetting(pid, key, true, { scope: "project" });
            await wb.pluginHost.flushPersistence?.();
            renderSettingsPluginsManager();
          },
        });
      } else {
        wb.pluginHost.setPluginSetting(pid, key, value);
      }
      renderSettingsPluginsManager();
      return true;
    },
    [clearAllSemanticDrafts, zh],
  );

  const commitSemanticStringDraft = useCallback(
    (key: string): boolean => {
      if (!Object.prototype.hasOwnProperty.call(semanticDraftsRef.current, key)) return true;
      const draftVal = semanticDraftsRef.current[key];
      if (!wb.pluginHost) {
        updateSemanticDraft(key, undefined);
        return true;
      }
      const curPersisted = String(
        wb.pluginHost.getPluginSetting(SEMANTIC_RECALL_PLUGIN_ID, key) ?? "",
      );
      if (draftVal.trim() === curPersisted.trim()) {
        updateSemanticDraft(key, undefined);
        return true;
      }
      const ok = handleSettingChange(SEMANTIC_RECALL_PLUGIN_ID, key, draftVal.trim());
      if (ok) {
        updateSemanticDraft(key, undefined);
      }
      // On validation failure, keep the draft text intact so the user can fix the typo and
      // signal callers (`onBeforeAction`) to abort instead of sending a key to the old URL.
      return ok;
    },
    [handleSettingChange, updateSemanticDraft],
  );

  const commitAllSemanticDrafts = useCallback((): boolean => {
    const keys = Object.keys(semanticDraftsRef.current);
    let allOk = true;
    for (const k of keys) {
      if (!commitSemanticStringDraft(k)) {
        allOk = false;
      }
    }
    return allOk;
  }, [commitSemanticStringDraft]);

  const targetEl = inline
    ? null
    : (container ??
      (typeof document !== "undefined" ? document.getElementById("settings-plugins-section") : null));
  if (!inline && !targetEl) return null;

  const plugins = wb.pluginHost ? wb.pluginHost.getInstalledPlugins() : [];

  const handleToggle = async (pid: string) => {
    if (!wb.pluginHost) return;
    const rec = wb.pluginHost.getPlugin(pid);
    if (!rec || rec.trustTier === "builtin") return;
    const targetEnabled = !rec.enabled;
    if (pid === SEMANTIC_RECALL_PLUGIN_ID) {
      clearAllSemanticDrafts();
    }
    const ok = await wb.pluginHost.setPluginEnabled(pid, targetEnabled);
    renderSettingsPluginsManager();
    if (!ok) {
      const latestRec = wb.pluginHost.getPlugin(pid);
      showToast(
        latestRec?.error ||
          (zh ? `无法切换插件 ${pid} 状态` : `Could not toggle plugin ${pid}`),
        "ERROR",
      );
      return;
    }
    const hasConfig =
      (rec.definition.manifest.settingsSchema?.length ?? 0) > 0 ||
      pid === SEMANTIC_RECALL_PLUGIN_ID;
    if (hasConfig) {
      setExpandedPlugins((prev) => ({ ...prev, [pid]: targetEnabled }));
    }
    showToast(
      targetEnabled
        ? zh
          ? `已启用插件 ${pid}`
          : `Plugin ${pid} enabled`
        : zh
          ? `已停用插件 ${pid}`
          : `Plugin ${pid} disabled`,
      "PLUGIN",
    );
  };

  const handleReload = async (pid: string) => {
    if (!wb.pluginHost) return;
    const ok = await wb.pluginHost.reloadPlugin(pid);
    renderSettingsPluginsManager();
    if (ok) {
      showToast(zh ? `插件已重新激活: ${pid}` : `Plugin reactivated: ${pid}`, "PLUGIN");
    } else {
      showToast(
        wb.pluginHost.getPlugin(pid)?.error ||
          (zh ? "重新激活失败" : "Failed to reactivate plugin"),
        "ERROR",
      );
    }
  };

  const handleRequestReset = (pid: string, pluginTitle: string) => {
    openActionConfirmModal({
      actionKey: `reset-plugin-settings::${pid}`,
      tone: "warning",
      title: t("confirm.resetPluginTitle"),
      description: t("confirm.resetPluginDesc"),
      targetBadge: `${pluginTitle} (${pid})`,
      confirmLabel: t("confirm.resetPluginConfirmBtn"),
      onConfirm: () => {
        if (!wb.pluginHost) return;
        if (pid === SEMANTIC_RECALL_PLUGIN_ID) {
          clearAllSemanticDrafts();
        }
        wb.pluginHost.resetPluginSettings(pid);
        renderSettingsPluginsManager();
        showToast(
          zh ? `已恢复插件 ${pid} 默认设置` : `Reset ${pid} settings to defaults`,
          "PLUGIN",
        );
      },
    });
  };

  const content = (
    <>
      <div className="ks-settings-group-title" id="plugins-master-strip">
        {t("settings.pluginsTitle")}
      </div>

      <div className="ks-plugins-registry-list" id="settings-plugins-list">
        {plugins.map((record) => {
          const def = record.definition.manifest;
          const isEnabled = record.enabled;
          const isBuiltin = record.trustTier === "builtin";
          const name = resolveLocalizedText(def.name, lang);
          const desc = resolveLocalizedText(def.description, lang);
          const verText = def.version ? `v${def.version}` : "";
          const canRetry = record.state === "circuit-broken" || record.state === "error";
          const hasError = Boolean(record.error);
          const isDormant = record.state === "dormant";
          const isStandby = record.state === "standby";
          const isPending = isDormant || isStandby || record.state === "activating";
          const dotClass = hasError
            ? "error"
            : record.active
              ? "active"
              : isPending
                ? "standby"
                : "disabled";
          const dotLevel = hasError
            ? "critical"
            : record.active
              ? "healthy"
              : isPending
                ? "warning"
                : undefined;

          const slots = def.slots ?? [];
          const activationEvents = (def.activationEvents ?? []).filter(
            (ev) => ev !== "*" && ev !== "onStartup",
          );
          const deps = def.dependencies ?? [];
          const settingsSchema = def.settingsSchema ?? [];
          const hasTags = slots.length > 0 || deps.length > 0 || activationEvents.length > 0;
          const hasConfig =
            (record.active || record.enabled) &&
            Boolean(wb.pluginHost) &&
            (settingsSchema.length > 0 || def.id === SEMANTIC_RECALL_PLUGIN_ID);
          const isConfigOpen = hasConfig && (Boolean(expandedPlugins[def.id]) || canRetry);

          return (
            <div
              key={def.id}
              className={`ks-plugin-card plugin-item-card ${record.active ? "is-active" : "is-disabled"}`}
              data-plugin-id={def.id}
              data-enabled={isEnabled ? "true" : "false"}
              data-active={record.active ? "true" : "false"}
              data-lifecycle-state={record.state ?? ""}
            >
              <div className="ks-plugin-card-head plugin-item-top">
                <div className="ks-plugin-card-title-row plugin-item-title-row">
                  <span
                    className={`ks-plugin-status-dot plugin-status-dot ${dotClass}`}
                    data-slot="badge-dot"
                    data-level={dotLevel}
                  />
                  <span className="ks-plugin-card-name plugin-name">{name}</span>
                  <span className="ks-plugin-card-id plugin-meta">
                    {verText}
                  </span>
                  {isBuiltin ? (
                    <span className="ks-plugin-tier-badge plugin-type-badge builtin">
                      {zh ? "内置核心" : "BUILTIN"}
                    </span>
                  ) : (
                    <span className="ks-plugin-tier-badge plugin-type-badge official">
                      {zh ? "官方扩展" : "OFFICIAL"}
                    </span>
                  )}
                </div>

                <div className="ks-plugin-card-actions plugin-item-actions">
                  {hasConfig ? (
                    <button
                      type="button"
                      className="ks-btn ks-settings-ghost-btn ks-plugin-config-toggle plugin-ctrl-btn"
                      data-plugin-config-toggle={def.id}
                      aria-expanded={isConfigOpen ? "true" : "false"}
                      aria-controls={`plugin-config-panel-${def.id}`}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        if (isConfigOpen && def.id === SEMANTIC_RECALL_PLUGIN_ID) {
                          if (!commitAllSemanticDrafts()) return;
                        }
                        setExpandedPlugins((prev) => ({ ...prev, [def.id]: !isConfigOpen }));
                      }}
                    >
                      <span>
                        {t(
                          isConfigOpen
                            ? "settings.pluginCollapseBtn"
                            : "settings.pluginConfigureBtn",
                        )}
                      </span>
                      <svg
                        className="ks-svg-icon"
                        width="11"
                        height="11"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="m6 9 6 6 6-6" />
                      </svg>
                    </button>
                  ) : null}

                  {isBuiltin ? (
                    <button
                      type="button"
                      className="ks-btn plugin-ctrl-btn active is-builtin-locked"
                      disabled
                      title={
                        zh
                          ? "内置核心模块常驻启用"
                          : "Built-in core module (always enabled)"
                      }
                    >
                      {zh ? "核心常驻" : "Core Locked"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={`ks-btn plugin-ctrl-btn${isEnabled ? " active" : ""}`}
                      data-plugin-toggle={def.id}
                      title={
                        isEnabled
                          ? zh
                            ? "停用此插件"
                            : "Disable plugin"
                          : zh
                            ? "启用此插件"
                            : "Enable plugin"
                      }
                      onClick={(ev) => {
                        ev.stopPropagation();
                        void handleToggle(def.id);
                      }}
                    >
                      {isEnabled
                        ? zh
                          ? "已启用"
                          : "Enabled"
                        : zh
                          ? "已停用"
                          : "Disabled"}
                    </button>
                  )}

                  {canRetry ? (
                    <button
                      type="button"
                      className="ks-btn plugin-ctrl-btn"
                      data-plugin-reload={def.id}
                      title={zh ? "重新激活插件" : "Retry activation"}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        void handleReload(def.id);
                      }}
                    >
                      {zh ? "重载恢复" : "Retry"}
                    </button>
                  ) : null}
                </div>
              </div>

              <div className="ks-plugin-card-desc plugin-desc">{desc}</div>

              {hasError ? (
                <div className="ks-plugin-card-error" data-plugin-error={def.id}>
                  {record.error ?? ""}
                </div>
              ) : isDormant ? (
                <div className="ks-plugin-card-standby" data-plugin-dormant={def.id}>
                  {zh
                    ? "已启用，按需延迟加载（将在首次触发对应命令或工具时激活）"
                    : "Enabled — on-demand lazy activation (activates on first matching trigger)"}
                </div>
              ) : isStandby ? (
                <div className="ks-plugin-card-standby" data-plugin-standby={def.id}>
                  {zh
                    ? "已启用，等待依赖插件激活后自动挂载"
                    : "Enabled — activates once its dependencies are active"}
                </div>
              ) : null}

              {hasConfig && wb.pluginHost ? (
                <div
                  className="ks-plugin-config-collapse"
                  id={`plugin-config-panel-${def.id}`}
                  data-plugin-config-panel={def.id}
                  data-expanded={isConfigOpen ? "true" : "false"}
                  aria-hidden={!isConfigOpen}
                >
                  <div className="ks-plugin-config-collapse-inner">
                    {settingsSchema.length > 0 ? (
                      <div className="ks-plugin-card-settings" data-plugin-settings-for={def.id}>
                        {settingsSchema.map((field) => {
                          if (
                            def.id === SEMANTIC_RECALL_PLUGIN_ID &&
                            (field.key === "reuseByokKey" || field.key === "apiKeyEnv") &&
                            wb.pluginHost!.getPluginSetting<string>(def.id, "provider", "ollama") !==
                              "openai_compat"
                          ) {
                            return null;
                          }
                          const fLabel = resolveLocalizedText(field.label, lang);
                          const rawCurVal = wb.pluginHost!.getPluginSetting(
                            def.id,
                            field.key,
                            field.default,
                            def.id === SEMANTIC_RECALL_PLUGIN_ID && field.key === "indexSources"
                              ? { scope: "project" }
                              : undefined,
                          );
                          const curVal =
                            def.id === SEMANTIC_RECALL_PLUGIN_ID && field.key === "indexSources"
                              ? Boolean(rawCurVal) &&
                                hasSemanticSourceIndexConsent(
                                  wb.pluginHost,
                                  wb.SNAP?.active_project_root,
                                )
                              : rawCurVal;
                          if (field.type === "boolean") {
                            return (
                              <label key={field.key} className="ks-plugin-setting-item">
                                <span>{fLabel}</span>
                                <input
                                  type="checkbox"
                                  data-plugin-setting-plugin={def.id}
                                  data-plugin-setting-key={field.key}
                                  data-plugin-setting-type="boolean"
                                  checked={Boolean(curVal)}
                                  onChange={(ev) =>
                                    handleSettingChange(def.id, field.key, ev.target.checked)
                                  }
                                />
                              </label>
                            );
                          }
                          if (field.type === "select" && field.options) {
                            return (
                              <label key={field.key} className="ks-plugin-setting-item">
                                <span>{fLabel}</span>
                                <select
                                  className="ks-input"
                                  data-plugin-setting-plugin={def.id}
                                  data-plugin-setting-key={field.key}
                                  data-plugin-setting-type="select"
                                  value={String(curVal)}
                                  onChange={(ev) =>
                                    handleSettingChange(def.id, field.key, ev.target.value)
                                  }
                                >
                                  {field.options.map((opt) => (
                                    <option key={opt.value} value={opt.value}>
                                      {resolveLocalizedText(opt.label, lang)}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            );
                          }
                          if (field.type === "string") {
                            const ph = resolveLocalizedText(field.placeholder, lang);
                            const isSemanticDeferred = def.id === SEMANTIC_RECALL_PLUGIN_ID;
                            const displayVal =
                              isSemanticDeferred &&
                              Object.prototype.hasOwnProperty.call(semanticDrafts, field.key)
                                ? semanticDrafts[field.key]
                                : String(curVal ?? field.default);
                            return (
                              <label key={field.key} className="ks-plugin-setting-item">
                                <span>{fLabel}</span>
                                <input
                                  type="text"
                                  className="ks-input ks-plugin-setting-text"
                                  data-plugin-setting-plugin={def.id}
                                  data-plugin-setting-key={field.key}
                                  data-plugin-setting-type="string"
                                  value={displayVal}
                                  placeholder={ph || undefined}
                                  onChange={(ev) => {
                                    if (isSemanticDeferred) {
                                      updateSemanticDraft(field.key, ev.target.value);
                                    } else {
                                      handleSettingChange(def.id, field.key, ev.target.value);
                                    }
                                  }}
                                  onBlur={() => {
                                    if (isSemanticDeferred) {
                                      commitSemanticStringDraft(field.key);
                                    }
                                  }}
                                  onKeyDown={(ev) => {
                                    if (!isSemanticDeferred || isImeKey(ev.nativeEvent)) return;
                                    if (ev.key === "Enter") {
                                      ev.preventDefault();
                                      commitSemanticStringDraft(field.key);
                                      (ev.currentTarget as HTMLInputElement).blur();
                                    } else if (ev.key === "Escape") {
                                      ev.preventDefault();
                                      ev.stopPropagation();
                                      updateSemanticDraft(field.key, undefined);
                                    }
                                  }}
                                />
                              </label>
                            );
                          }
                          return (
                            <label key={field.key} className="ks-plugin-setting-item">
                              <span>{fLabel}</span>
                              <input
                                type="number"
                                className="ks-input ks-plugin-setting-number"
                                data-plugin-setting-plugin={def.id}
                                data-plugin-setting-key={field.key}
                                data-plugin-setting-type="number"
                                value={String(curVal ?? field.default)}
                                min={typeof field.min === "number" ? field.min : undefined}
                                max={typeof field.max === "number" ? field.max : undefined}
                                step={typeof field.step === "number" ? field.step : undefined}
                                onChange={(ev) =>
                                  handleSettingChange(def.id, field.key, Number(ev.target.value))
                                }
                              />
                            </label>
                          );
                        })}
                        <button
                          type="button"
                          className="ks-btn ks-settings-ghost-btn plugin-ctrl-btn"
                          data-plugin-settings-reset={def.id}
                          title={
                            zh ? "恢复此插件默认参数" : "Reset plugin settings to defaults"
                          }
                          onClick={(ev) => {
                            ev.stopPropagation();
                            handleRequestReset(def.id, name);
                          }}
                        >
                          {zh ? "恢复默认" : "Reset"}
                        </button>
                      </div>
                    ) : null}

                    {def.id === SEMANTIC_RECALL_PLUGIN_ID ? (
                      <SemanticRecallPluginControls
                        lang={lang}
                        enabled={isEnabled}
                        settingsRevision={settingsRevision}
                        isExpanded={isConfigOpen}
                        onBeforeAction={commitAllSemanticDrafts}
                      />
                    ) : null}
                  </div>
                </div>
              ) : null}

              {hasTags ? (
                <details className="ks-plugin-slots-details">
                  <summary className="ks-plugin-slots-summary">
                    <span>
                      {tf("settings.pluginCapabilities", {
                        n: deps.length + activationEvents.length + slots.length,
                      })}
                    </span>
                    <svg
                      className="ks-svg-icon"
                      width="11"
                      height="11"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="m6 9 6 6 6-6" />
                    </svg>
                  </summary>
                  <div className="ks-plugin-card-slots plugin-slots-row">
                    {deps.map((depId) => (
                      <span
                        key={`dep:${depId}`}
                        className="ks-plugin-slot-pill plugin-dep-pill"
                        data-plugin-dep={depId}
                      >
                        {zh ? "依赖" : "dep"}: {depId}
                      </span>
                    ))}
                    {activationEvents.map((ev) => (
                      <span
                        key={`act:${ev}`}
                        className="ks-plugin-slot-pill plugin-activation-pill"
                        data-plugin-activation={ev}
                      >
                        {zh ? "按需" : "on-demand"}: {ev}
                      </span>
                    ))}
                    {slots.map((s) => (
                      <span key={`slot:${s}`} className="ks-plugin-slot-pill plugin-slot-pill">
                        {s}
                      </span>
                    ))}
                  </div>
                </details>
              ) : null}
            </div>
          );
        })}
      </div>
    </>
  );

  return inline ? content : createPortal(content, targetEl!);
}
