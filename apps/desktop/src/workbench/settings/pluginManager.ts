// Settings: installed plugins manager.
import { resolveLocalizedText } from "../../pluginSystem.ts";
import { escapeHtml, showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { openActionConfirmModal } from "../core/modals.ts";
import { wb } from "../core/state.ts";

export function renderSettingsPluginsManager() {
  if (!wb.pluginHost) return;
  const listEl = document.getElementById("plugins-installed-list") || document.getElementById("settings-plugins-list");
  if (!listEl) return;
  const plugins = wb.pluginHost.getInstalledPlugins();
  const zh = wb.currentLang === "zh";

  listEl.innerHTML = plugins
    .map((record) => {
      const def = record.definition.manifest;
      const isEnabled = record.enabled;
      const isBuiltin = record.trustTier === "builtin";
      const name = resolveLocalizedText(def.name, wb.currentLang === "en" ? "en" : "zh");
      const desc = resolveLocalizedText(def.description, wb.currentLang === "en" ? "en" : "zh");

      const typeBadge = isBuiltin
        ? `<span class="ks-plugin-tier-badge plugin-type-badge builtin">${zh ? "内置核心" : "BUILTIN"}</span>`
        : `<span class="ks-plugin-tier-badge plugin-type-badge official">${zh ? "官方扩展" : "OFFICIAL"}</span>`;

      const slots = (def.slots ?? [])
        .map((s) => `<span class="ks-plugin-slot-pill plugin-slot-pill">${escapeHtml(s)}</span>`)
        .join("");
      const activationEventsHtml = (def.activationEvents ?? [])
        .filter((ev) => ev !== "*" && ev !== "onStartup")
        .map(
          (ev) =>
            `<span class="ks-plugin-slot-pill plugin-activation-pill" data-plugin-activation="${escapeHtml(ev)}">${zh ? "按需" : "on-demand"}: ${escapeHtml(ev)}</span>`,
        )
        .join("");
      const depsHtml = (def.dependencies ?? [])
        .map(
          (depId) =>
            `<span class="ks-plugin-slot-pill plugin-dep-pill" data-plugin-dep="${escapeHtml(depId)}">${zh ? "依赖" : "dep"}: ${escapeHtml(depId)}</span>`,
        )
        .join("");
      const authorText = def.author ? ` · ${escapeHtml(def.author)}` : "";
      const verText = def.version ? `v${escapeHtml(def.version)}` : "";

      const toggleActionHtml = isBuiltin
        ? `<button type="button" class="ks-btn plugin-ctrl-btn active is-builtin-locked" disabled title="${zh ? "内置核心模块常驻启用" : "Built-in core module (always enabled)"}">
            ${zh ? "核心常驻" : "Core Locked"}
          </button>`
        : `<button type="button" class="ks-btn plugin-ctrl-btn ${isEnabled ? "active" : ""}" data-plugin-toggle="${escapeHtml(def.id)}" title="${isEnabled ? (zh ? "停用此插件" : "Disable plugin") : (zh ? "启用此插件" : "Enable plugin")}">
            ${isEnabled ? (zh ? "已启用" : "Enabled") : (zh ? "已停用" : "Disabled")}
          </button>`;

      const canRetry = record.state === "circuit-broken" || record.state === "error";
      const reloadBtnHtml = canRetry
        ? `<button type="button" class="ks-btn plugin-ctrl-btn" data-plugin-reload="${escapeHtml(def.id)}" title="${zh ? "重新激活插件" : "Retry activation"}">
            ${zh ? "重载恢复" : "Retry"}
          </button>`
        : "";

      const hasError = Boolean(record.error);
      // `dormant` waits for an `activationEvents` trigger; `standby` waits for dependencies.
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
            : "";
      const errorBannerHtml = hasError
        ? `<div class="ks-plugin-card-error" data-plugin-error="${escapeHtml(def.id)}">${escapeHtml(record.error ?? "")}</div>`
        : isDormant
          ? `<div class="ks-plugin-card-standby" data-plugin-dormant="${escapeHtml(def.id)}">${zh ? "已启用 · 按需延迟加载（将在首次触发对应命令/工具时激活）" : "Enabled · On-demand lazy activation (activates on first matching trigger)"}</div>`
          : isStandby
            ? `<div class="ks-plugin-card-standby" data-plugin-standby="${escapeHtml(def.id)}">${zh ? "已启用 · 等待依赖插件激活后自动挂载" : "Enabled · Activates once its dependencies are active"}</div>`
            : "";

      const settingsSchema = def.settingsSchema ?? [];
      const settingsHtml =
        record.active && settingsSchema.length > 0 && wb.pluginHost
          ? `<div class="ks-plugin-card-settings" data-plugin-settings-for="${escapeHtml(def.id)}">
              ${settingsSchema
                .map((field) => {
                  const fLabel = resolveLocalizedText(
                    field.label,
                    wb.currentLang === "en" ? "en" : "zh",
                  );
                  const curVal = wb.pluginHost!.getPluginSetting(def.id, field.key, field.default);
                  if (field.type === "boolean") {
                    const checked = Boolean(curVal);
                    return `<label class="ks-plugin-setting-item">
                      <span>${escapeHtml(fLabel)}</span>
                      <input type="checkbox" data-plugin-setting-plugin="${escapeHtml(def.id)}" data-plugin-setting-key="${escapeHtml(field.key)}" data-plugin-setting-type="boolean" ${checked ? "checked" : ""} />
                    </label>`;
                  }
                  if (field.type === "select" && field.options) {
                    const optsHtml = field.options
                      .map((o) => {
                        const oLabel = resolveLocalizedText(
                          o.label,
                          wb.currentLang === "en" ? "en" : "zh",
                        );
                        return `<option value="${escapeHtml(o.value)}" ${String(curVal) === o.value ? "selected" : ""}>${escapeHtml(oLabel)}</option>`;
                      })
                      .join("");
                    return `<label class="ks-plugin-setting-item">
                      <span>${escapeHtml(fLabel)}</span>
                      <select class="ks-input" data-plugin-setting-plugin="${escapeHtml(def.id)}" data-plugin-setting-key="${escapeHtml(field.key)}" data-plugin-setting-type="select">${optsHtml}</select>
                    </label>`;
                  }
                  if (field.type === "string") {
                    const ph = resolveLocalizedText(
                      field.placeholder,
                      wb.currentLang === "en" ? "en" : "zh",
                    );
                    return `<label class="ks-plugin-setting-item">
                      <span>${escapeHtml(fLabel)}</span>
                      <input type="text" class="ks-input ks-plugin-setting-text" data-plugin-setting-plugin="${escapeHtml(def.id)}" data-plugin-setting-key="${escapeHtml(field.key)}" data-plugin-setting-type="string" value="${escapeHtml(String(curVal ?? field.default))}" ${ph ? `placeholder="${escapeHtml(ph)}"` : ""} />
                    </label>`;
                  }
                  return `<label class="ks-plugin-setting-item">
                    <span>${escapeHtml(fLabel)}</span>
                    <input type="number" class="ks-input ks-plugin-setting-number" data-plugin-setting-plugin="${escapeHtml(def.id)}" data-plugin-setting-key="${escapeHtml(field.key)}" data-plugin-setting-type="number" value="${escapeHtml(String(curVal ?? field.default))}" ${typeof field.min === "number" ? `min="${field.min}"` : ""} ${typeof field.max === "number" ? `max="${field.max}"` : ""} ${typeof field.step === "number" ? `step="${field.step}"` : ""} />
                  </label>`;
                })
                .join("")}
              <button type="button" class="ks-btn plugin-ctrl-btn" data-plugin-settings-reset="${escapeHtml(def.id)}" title="${zh ? "恢复此插件默认参数" : "Reset plugin settings to defaults"}">${zh ? "恢复默认" : "Reset"}</button>
            </div>`
          : "";

      return `<div class="ks-plugin-card plugin-item-card ${record.active ? "is-active" : "is-disabled"}" data-plugin-id="${escapeHtml(def.id)}" data-enabled="${isEnabled ? "true" : "false"}" data-active="${record.active ? "true" : "false"}" data-lifecycle-state="${escapeHtml(record.state ?? "")}">
        <div class="ks-plugin-card-head plugin-item-top">
          <div class="ks-plugin-card-title-row plugin-item-title-row">
            <span class="ks-plugin-status-dot plugin-status-dot ${dotClass}" data-slot="badge-dot" ${dotLevel ? `data-level="${dotLevel}"` : ""}></span>
            <span class="ks-plugin-card-name plugin-name">${escapeHtml(name)}</span>
            <span class="ks-plugin-card-id plugin-meta">${escapeHtml(verText)}${authorText}</span>
            ${typeBadge}
          </div>
          <div class="ks-plugin-card-actions plugin-item-actions">
            ${toggleActionHtml}
            ${reloadBtnHtml}
          </div>
        </div>
        <div class="ks-plugin-card-desc plugin-desc">${escapeHtml(desc)}</div>
        ${errorBannerHtml}
        ${settingsHtml}
        ${slots || depsHtml || activationEventsHtml ? `<div class="ks-plugin-card-slots plugin-slots-row">${depsHtml}${activationEventsHtml}${slots}</div>` : ""}
      </div>`;
    })
    .join("");

  listEl.querySelectorAll<HTMLElement>("[data-plugin-toggle]").forEach((btn) => {
    btn.onclick = async (ev) => {
      ev.stopPropagation();
      const pid = btn.dataset.pluginToggle;
      if (!pid || !wb.pluginHost) return;
      const rec = wb.pluginHost.getPlugin(pid);
      if (!rec || rec.trustTier === "builtin") return;
      const targetEnabled = !rec.enabled;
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
      showToast(
        targetEnabled
          ? (zh ? `已启用插件 ${pid}` : `Plugin ${pid} enabled`)
          : (zh ? `已停用插件 ${pid}` : `Plugin ${pid} disabled`),
        "PLUGIN",
      );
    };
  });

  listEl.querySelectorAll<HTMLElement>("[data-plugin-reload]").forEach((btn) => {
    btn.onclick = async (ev) => {
      ev.stopPropagation();
      const pid = btn.dataset.pluginReload;
      if (!pid || !wb.pluginHost) return;
      const ok = await wb.pluginHost.reloadPlugin(pid);
      renderSettingsPluginsManager();
      if (ok) {
        showToast(zh ? `插件已重新激活: ${pid}` : `Plugin reactivated: ${pid}`, "PLUGIN");
      } else {
        showToast(wb.pluginHost.getPlugin(pid)?.error || (zh ? `重新激活失败` : `Failed to reactivate plugin`), "ERROR");
      }
    };
  });

  listEl
    .querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-plugin-setting-plugin]")
    .forEach((inp) => {
      inp.onchange = () => {
        const pid = inp.dataset.pluginSettingPlugin;
        const key = inp.dataset.pluginSettingKey;
        const typ = inp.dataset.pluginSettingType;
        if (!pid || !key || !wb.pluginHost) return;
        const rawVal =
          typ === "boolean"
            ? (inp as HTMLInputElement).checked
            : typ === "number"
              ? Number(inp.value)
              : inp.value;
        const saved = wb.pluginHost.setPluginSetting(pid, key, rawVal);
        if (typ === "number") {
          inp.value = String(saved);
        }
      };
    });

  listEl.querySelectorAll<HTMLElement>("[data-plugin-settings-reset]").forEach((btn) => {
    btn.onclick = (ev) => {
      ev.stopPropagation();
      const pid = btn.dataset.pluginSettingsReset;
      if (!pid || !wb.pluginHost) return;
      const rec = wb.pluginHost.getInstalledPlugins().find((r) => r.definition.manifest.id === pid);
      const pluginTitle = rec
        ? resolveLocalizedText(rec.definition.manifest.name, wb.currentLang === "en" ? "en" : "zh")
        : pid;
      openActionConfirmModal({
        actionKey: `reset-plugin-settings::${pid}`,
        tone: "warning",
        title: t("confirm.resetPluginTitle"),
        description: t("confirm.resetPluginDesc"),
        targetBadge: `${pluginTitle} (${pid})`,
        confirmLabel: t("confirm.resetPluginConfirmBtn"),
        onConfirm: () => {
          if (!wb.pluginHost) return;
          wb.pluginHost.resetPluginSettings(pid);
          renderSettingsPluginsManager();
          showToast(
            zh ? `已恢复插件 ${pid} 默认设置` : `Reset ${pid} settings to defaults`,
            "PLUGIN",
          );
        },
      });
    };
  });
}
