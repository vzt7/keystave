import { type CSSProperties, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "#components/ui/select";
import { useSlidingTabIndicator } from "#hooks/useSlidingTabIndicator";
import { listModuleParamSpecs } from "../canvas/theme/moduleParams.ts";
import { listCanvasStyleModuleIds } from "../canvas/theme/styleRegistry.ts";
import { getCanvasTheme, listCanvasThemes } from "../canvas/theme/themeRegistry.ts";
import type { CanvasThemeManifest } from "../canvas/theme/themeTypes.ts";
import { t, tf } from "../core/i18n.ts";
import { wb } from "../core/state.ts";
import {
  CUSTOMIZABLE_NUMBER_TOKENS,
  CUSTOMIZABLE_THEME_MODULES,
  CUSTOMIZABLE_THEME_TOKENS,
  isBuiltinThemeId,
  resolveThemeCustomizeMode,
  type CustomizableNumberToken,
  type CustomizableThemeModule,
  type CustomizableThemeToken,
} from "../settings/themeDraftModel.ts";
import {
  canvasThemeSettingsStore,
  closeThemeCustomizePanel,
  closeThemeManageRow,
  confirmDeleteCustomTheme,
  confirmRenameCustomTheme,
  openThemeDeleteRow,
  openThemeRenameRow,
  requestResetModifiedBuiltinTheme,
  saveCustomThemeDraft,
  selectCanvasThemeCard,
  setThemeDraftBase,
  setThemeDraftId,
  setThemeDraftModule,
  setThemeDraftName,
  setThemeDraftNumberToken,
  setThemeDraftParam,
  setThemeDraftToken,
  setThemeRenameNewId,
  startNewCustomTheme,
  toggleEditCurrentTheme,
} from "../settings/themeSettings.ts";
import { getCanvasThemeLabel } from "../toolbar/toolbarUi.ts";
import { useHudStore } from "./useHudStore.ts";

const BUILTIN_CARD_ORDER = ["studio", "cosmos", "sky", "metropolis", "oasis"] as const;

const TOKEN_FIELDS: ReadonlyArray<{
  token: CustomizableThemeToken;
  id: string;
  labelKey: string;
}> = [
  { token: "accent.primary", id: "theme-custom-accent", labelKey: "themeCustom.accent" },
  { token: "canvas.ground", id: "theme-custom-ground", labelKey: "themeCustom.ground" },
  { token: "surface.card", id: "theme-custom-card", labelKey: "themeCustom.card" },
];

const MODULE_FIELDS_3D: ReadonlyArray<{
  slot: CustomizableThemeModule;
  id: string;
  labelKey: string;
}> = [
  { slot: "backdrop3d", id: "theme-custom-backdrop3d", labelKey: "themeCustom.moduleBackdrop" },
  { slot: "territory3d", id: "theme-custom-territory3d", labelKey: "themeCustom.moduleTerritory" },
  { slot: "sculpture3d", id: "theme-custom-sculpture3d", labelKey: "themeCustom.moduleSculpture" },
  { slot: "edge", id: "theme-custom-edge", labelKey: "themeCustom.moduleEdge" },
  {
    slot: "territory_props",
    id: "theme-custom-territory-props",
    labelKey: "themeCustom.moduleProps",
  },
  { slot: "mesh_family", id: "theme-custom-mesh-family", labelKey: "themeCustom.moduleMesh" },
];

const MODULE_FIELDS_2D: ReadonlyArray<{
  slot: CustomizableThemeModule;
  id: string;
  labelKey: string;
}> = [
  { slot: "backdrop2d", id: "theme-custom-backdrop2d", labelKey: "themeCustom.moduleBackdrop2d" },
  { slot: "card", id: "theme-custom-card-style", labelKey: "themeCustom.moduleCard" },
];

type ThemeCustomizeTabId = "base" | "3d" | "2d";

const THEME_CUSTOMIZE_TABS: ReadonlyArray<{ id: ThemeCustomizeTabId; labelKey: string }> = [
  { id: "base", labelKey: "themeCustom.tabBase" },
  { id: "3d", labelKey: "themeCustom.tab3d" },
  { id: "2d", labelKey: "themeCustom.tab2d" },
];

const NUMBER_FIELDS: ReadonlyArray<{
  token: CustomizableNumberToken;
  id: string;
  labelKey: string;
  min: number;
  max: number;
  step: number;
}> = [
  {
    token: "motion.transitionSec",
    id: "theme-custom-transition",
    labelKey: "themeCustom.transition",
    min: CUSTOMIZABLE_NUMBER_TOKENS[0][1],
    max: CUSTOMIZABLE_NUMBER_TOKENS[0][2],
    step: CUSTOMIZABLE_NUMBER_TOKENS[0][3],
  },
  {
    token: "material.accentMix",
    id: "theme-custom-accent-mix",
    labelKey: "themeCustom.accentMix",
    min: CUSTOMIZABLE_NUMBER_TOKENS[1][1],
    max: CUSTOMIZABLE_NUMBER_TOKENS[1][2],
    step: CUSTOMIZABLE_NUMBER_TOKENS[1][3],
  },
];

const PARAM_GROUP_SLOTS_3D: ReadonlyArray<{ slot: CustomizableThemeModule; labelKey: string }> = [
  { slot: "backdrop3d", labelKey: "themeCustom.moduleBackdrop" },
  { slot: "territory3d", labelKey: "themeCustom.moduleTerritory" },
  { slot: "sculpture3d", labelKey: "themeCustom.moduleSculpture" },
  { slot: "edge", labelKey: "themeCustom.moduleEdge" },
];

const PARAM_GROUP_SLOTS_2D: ReadonlyArray<{ slot: CustomizableThemeModule; labelKey: string }> = [
  { slot: "backdrop2d", labelKey: "themeCustom.moduleBackdrop2d" },
  { slot: "card", labelKey: "themeCustom.moduleCard" },
];

const formatNumber = (value: number) => String(Number(value.toFixed(2)));

function themeSwatchStyle(theme: CanvasThemeManifest): CSSProperties {
  return {
    ["--theme-ground" as string]: theme.tokens["canvas.ground"],
    ["--theme-card" as string]: theme.tokens["surface.card"],
    ["--theme-accent" as string]: theme.tokens["accent.primary"],
  };
}

export function SettingsCanvasThemeIsland({
  inline = false,
  container,
}: {
  inline?: boolean;
  container?: HTMLElement | null;
}) {
  const storeSnap = useHudStore((st) => st.snapshot);
  const hudLang = useHudStore((st) => st.lang);
  const s = useStore(canvasThemeSettingsStore);
  const snap = storeSnap ?? wb.SNAP;
  const lang = wb.currentLang === "en" ? "en" : hudLang === "en" ? "en" : "zh";

  const customizeRef = useRef<HTMLDivElement>(null);
  const customizeTabsRef = useRef<HTMLDivElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const [customizeTab, setCustomizeTab] = useState<ThemeCustomizeTabId>("base");
  const prevPanelStateRef = useRef(s.panelState);

  useLayoutEffect(() => {
    if (prevPanelStateRef.current === "closed" && s.panelState !== "closed") {
      setCustomizeTab("base");
    }
    prevPanelStateRef.current = s.panelState;
  }, [s.panelState]);

  const customizeTabsSlider = useSlidingTabIndicator(
    customizeTabsRef,
    {
      activeSelector: ".ks-theme-tab-btn.active",
      axis: "x",
      isVisible: s.panelState !== "closed",
    },
    [customizeTab, lang, s.panelState],
  );

  const selectCustomizeTab = (next: ThemeCustomizeTabId) => {
    setCustomizeTab(next);
    requestAnimationFrame(() => customizeTabsSlider.current?.sync());
  };

  const targetEl = inline
    ? null
    : (container ??
      (typeof document !== "undefined"
        ? document.getElementById("settings-canvas-theme-group")
        : null));
  if (!inline && !targetEl) return null;

  const themes = listCanvasThemes();
  const active = getCanvasTheme(snap?.active_theme_id);
  const builtinSet = new Set<string>(BUILTIN_CARD_ORDER);
  const customThemes = themes.filter((th) => !builtinSet.has(th.id));

  const activeIsBuiltin = isBuiltinThemeId(active.id);
  const activeIsModifiedBuiltin = activeIsBuiltin && active.source === "vault";
  const currentBadgeMode = activeIsModifiedBuiltin
    ? "update"
    : activeIsBuiltin
      ? "builtin"
      : "create";
  const currentBadgeText = activeIsModifiedBuiltin
    ? t("themeCustom.badgeModified")
    : activeIsBuiltin
      ? t("themeCustom.badgeBuiltin")
      : t("themeCustom.badgeCustom");

  const base = getCanvasTheme(s.form.baseId);
  const isCreate = s.panelState === "create";
  const customizeMode = isCreate
    ? "create"
    : resolveThemeCustomizeMode({ id: s.form.id || base.id }, base);
  const baseLabel = getCanvasThemeLabel(base.id);
  const baseIsBuiltin = isBuiltinThemeId(base.id);
  const showCustomManage = customizeMode === "update" && !baseIsBuiltin;

  const customTitle =
    customizeMode === "update"
      ? tf("themeCustom.titleEditNamed", { name: baseLabel })
      : customizeMode === "fork"
        ? t("themeCustom.titleFork")
        : t("themeCustom.title");
  const customModeBadge =
    customizeMode === "update"
      ? t("themeCustom.modeEdit")
      : customizeMode === "fork"
        ? t("themeCustom.modeFork")
        : t("themeCustom.modeNew");
  const customDesc =
    customizeMode === "update"
      ? baseIsBuiltin
        ? tf("themeCustom.descEditBuiltin", { name: baseLabel })
        : tf("themeCustom.descEdit", { name: baseLabel, id: base.id })
      : customizeMode === "fork"
        ? tf("themeCustom.descFork", {
            name: baseLabel,
            id: s.form.id.trim() || "new-theme",
          })
        : t("themeCustom.desc");
  const customSaveLabel =
    customizeMode === "update"
      ? t("themeCustom.saveUpdate")
      : customizeMode === "fork"
        ? t("themeCustom.saveFork")
        : t("themeCustom.save");

  const handleOpenNew = () => {
    startNewCustomTheme();
    requestAnimationFrame(() => {
      customizeRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
      nameInputRef.current?.focus();
    });
  };

  const handleToggleEdit = () => {
    const opened = toggleEditCurrentTheme();
    if (opened) {
      requestAnimationFrame(() => {
        customizeRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
      });
    }
  };

  const content = (
    <>
      <div className="ks-settings-group-bar" id="canvas-theme-action-bar">
        <div className="ks-theme-action-info">
          <span className="ks-settings-group-title">{t("settings.groupCanvasTheme")}</span>
          <span className="ks-theme-action-sep" aria-hidden="true">/</span>
          <span className="ks-theme-action-name" id="theme-current-name">
            {getCanvasThemeLabel(active.id)}
          </span>
          <span
            className="ks-theme-mode-badge"
            id="theme-current-badge"
            data-mode={currentBadgeMode}
          >
            {currentBadgeText}
          </span>
        </div>
        <div className="ks-theme-action-btns">
          <button
            type="button"
            className="ks-btn ks-settings-ghost-btn"
            id="theme-action-reset-btn"
            hidden={!activeIsModifiedBuiltin}
            disabled={s.busy}
            onClick={() => requestResetModifiedBuiltinTheme()}
          >
            <span>{t("themeCustom.restoreDefault")}</span>
          </button>
          <button
            type="button"
            className="ks-btn ks-settings-ghost-btn"
            id="theme-action-edit-btn"
            onClick={handleToggleEdit}
          >
            <span id="theme-action-edit-label">
              {s.panelState === "edit"
                ? t("themeCustom.closeEditor")
                : t("themeCustom.editCurrent")}
            </span>
          </button>
          <button
            type="button"
            className="ks-btn ks-settings-ghost-btn"
            id="theme-action-new-btn"
            onClick={handleOpenNew}
          >
            <span>{t("themeCustom.newCard")}</span>
          </button>
        </div>
      </div>

      <div className="ks-theme-gallery" id="canvas-theme-gallery" role="group" aria-label="Canvas themes">
        {BUILTIN_CARD_ORDER.map((id) => {
          const theme = getCanvasTheme(id);
          const isModified = theme.source === "vault";
          return (
            <button
              key={id}
              type="button"
              className={`ks-theme-card${active.id === id ? " active" : ""}`}
              data-theme-card={id}
              style={themeSwatchStyle(theme)}
              onClick={() => selectCanvasThemeCard(id)}
            >
              <span className="ks-theme-card-swatch" aria-hidden="true">
                <i data-swatch="card" />
                <i data-swatch="accent" />
              </span>
              <span className="ks-theme-card-meta">
                <span className="ks-theme-card-name">{getCanvasThemeLabel(id)}</span>
                {isModified ? (
                  <span className="ks-theme-card-tag">{t("themeCustom.modifiedTag")}</span>
                ) : null}
              </span>
            </button>
          );
        })}

        <div className="ks-theme-gallery-custom" id="canvas-theme-gallery-custom">
          {customThemes.map((theme) => (
            <button
              key={theme.id}
              type="button"
              className={`ks-theme-card${active.id === theme.id ? " active" : ""}`}
              data-theme-card={theme.id}
              style={themeSwatchStyle(theme)}
              onClick={() => selectCanvasThemeCard(theme.id)}
            >
              <span className="ks-theme-card-swatch" aria-hidden="true">
                <i data-swatch="card" />
                <i data-swatch="accent" />
              </span>
              <span className="ks-theme-card-meta">
                <span className="ks-theme-card-name">{getCanvasThemeLabel(theme.id)}</span>
                <span className="ks-theme-card-tag">{t("themeCustom.cardTag")}</span>
              </span>
            </button>
          ))}
        </div>

        <button
          type="button"
          className="ks-theme-card ks-theme-card-new"
          id="theme-gallery-new-btn"
          onClick={handleOpenNew}
        >
          <span className="ks-theme-card-swatch ks-theme-card-swatch-new" aria-hidden="true">
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
            >
              <path d="M12 5v14M5 12h14" />
            </svg>
          </span>
          <span className="ks-theme-card-meta">
            <span className="ks-theme-card-name">{t("themeCustom.newCard")}</span>
          </span>
        </button>
      </div>

      <div
        ref={customizeRef}
        className="ks-theme-customize"
        id="canvas-theme-customize"
        hidden={s.panelState === "closed"}
      >
        <div className="ks-theme-customize-head">
          <div className="ks-theme-customize-title-row">
            <span className="ks-settings-title" id="theme-custom-title">
              {customTitle}
            </span>
            <span
              className="ks-theme-mode-badge"
              id="theme-custom-mode-badge"
              data-mode={customizeMode}
            >
              {customModeBadge}
            </span>
            <button
              type="button"
              className="ks-btn ks-settings-ghost-btn ks-theme-reset-new-btn"
              id="theme-custom-new-btn"
              hidden={isCreate}
              onClick={handleOpenNew}
            >
              <span>{t("themeCustom.switchToNew")}</span>
            </button>
          </div>
          <span className="ks-settings-desc" id="theme-custom-desc">
            {customDesc}
          </span>
        </div>

        <div
          className="ks-theme-identity-grid"
          hidden={!isCreate && baseIsBuiltin}
        >
          <label
            className="ks-theme-field ks-theme-field-identity"
            id="theme-custom-name-field"
            hidden={!isCreate && baseIsBuiltin}
          >
            <span id="theme-custom-name-label">
              {customizeMode === "update" ? t("themeCustom.nameEdit") : t("themeCustom.name")}
            </span>
            <input
              ref={nameInputRef}
              type="text"
              id="theme-custom-name"
              maxLength={40}
              autoComplete="off"
              placeholder={t("themeCustom.namePlaceholder")}
              value={s.form.name}
              onChange={(ev) => setThemeDraftName(ev.target.value)}
            />
          </label>

          <div
            className="ks-theme-field ks-theme-field-identity"
            id="theme-custom-base-field"
            hidden={!isCreate}
          >
            <span>{t("themeCustom.base")}</span>
            <Select
              value={s.form.baseId}
              onValueChange={(next) => {
                if (typeof next === "string") setThemeDraftBase(next);
              }}
            >
              <SelectTrigger id="theme-custom-base" aria-label={t("themeCustom.base")}>
                <SelectValue>{() => baseLabel}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {themes.map((th) => (
                  <SelectItem key={th.id} value={th.id}>
                    {getCanvasThemeLabel(th.id)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <label className="ks-theme-field ks-theme-field-identity" id="theme-custom-id-field" hidden>
          <span>{t("themeCustom.id")}</span>
          <input
            type="text"
            id="theme-custom-id"
            maxLength={40}
            autoComplete="off"
            spellCheck={false}
            placeholder={t("themeCustom.idPlaceholder")}
            value={s.form.id}
            onChange={(ev) => setThemeDraftId(ev.target.value)}
          />
        </label>

        <div
          ref={customizeTabsRef}
          className="ks-theme-tabs"
          id="theme-custom-tabs"
          role="tablist"
          aria-label={t("themeCustom.tabsLabel")}
          data-active-theme-tab={customizeTab}
          onKeyDown={(ev) => {
            const idx = THEME_CUSTOMIZE_TABS.findIndex((item) => item.id === customizeTab);
            if (idx < 0) return;
            let nextIdx = idx;
            if (ev.key === "ArrowRight") nextIdx = (idx + 1) % THEME_CUSTOMIZE_TABS.length;
            else if (ev.key === "ArrowLeft")
              nextIdx = (idx - 1 + THEME_CUSTOMIZE_TABS.length) % THEME_CUSTOMIZE_TABS.length;
            else if (ev.key === "Home") nextIdx = 0;
            else if (ev.key === "End") nextIdx = THEME_CUSTOMIZE_TABS.length - 1;
            else return;
            ev.preventDefault();
            const nextTab = THEME_CUSTOMIZE_TABS[nextIdx]!;
            selectCustomizeTab(nextTab.id);
            customizeTabsRef.current
              ?.querySelector<HTMLButtonElement>(`[data-theme-custom-tab="${nextTab.id}"]`)
              ?.focus();
          }}
        >
          <span className="ks-theme-tab-slider" data-slot="tab-slider" aria-hidden="true" />
          {THEME_CUSTOMIZE_TABS.map((tab) => {
            const isActive = customizeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                id={`theme-custom-tab-${tab.id}`}
                className={`ks-theme-tab-btn${isActive ? " active" : ""}`}
                role="tab"
                aria-selected={isActive ? "true" : "false"}
                aria-controls={`theme-custom-panel-${tab.id}`}
                tabIndex={isActive ? 0 : -1}
                data-theme-custom-tab={tab.id}
                onClick={(ev) => {
                  ev.stopPropagation();
                  selectCustomizeTab(tab.id);
                }}
              >
                <span>{t(tab.labelKey)}</span>
              </button>
            );
          })}
        </div>

        {/* Panel 1: Colors & Motion */}
        <div
          className="ks-theme-tab-panel"
          id="theme-custom-panel-base"
          role="tabpanel"
          aria-labelledby="theme-custom-tab-base"
          hidden={customizeTab !== "base"}
        >
          <div className="ks-theme-customize-grid">
            {TOKEN_FIELDS.map((field) => (
              <label key={field.token} className="ks-theme-field">
                <span>{t(field.labelKey)}</span>
                <input
                  type="color"
                  id={field.id}
                  data-theme-token={field.token}
                  value={(s.form.tokens[field.token] || "#000000").toLowerCase()}
                  onChange={(ev) => setThemeDraftToken(field.token, ev.target.value)}
                />
              </label>
            ))}
          </div>
          <div className="ks-theme-numbers-grid">
            {NUMBER_FIELDS.map((field) => {
              const val = s.form.numberTokens[field.token];
              const formatted = formatNumber(val);
              return (
                <label key={field.token} className="ks-theme-field ks-theme-field-number">
                  <span className="ks-theme-field-label">
                    <span>{t(field.labelKey)}</span>
                    <span className="ks-theme-field-value" data-theme-number-value={field.token}>
                      {field.token === "motion.transitionSec" ? `${formatted} s` : formatted}
                    </span>
                  </span>
                  <input
                    type="range"
                    id={field.id}
                    data-theme-number-token={field.token}
                    min={field.min}
                    max={field.max}
                    step={field.step}
                    value={val}
                    onChange={(ev) => setThemeDraftNumberToken(field.token, Number(ev.target.value))}
                  />
                </label>
              );
            })}
          </div>
        </div>

        {/* Panel 2: 3D Modules & Parameters */}
        <div
          className="ks-theme-tab-panel"
          id="theme-custom-panel-3d"
          role="tabpanel"
          aria-labelledby="theme-custom-tab-3d"
          hidden={customizeTab !== "3d"}
        >
          <div className="ks-theme-customize-grid">
            {MODULE_FIELDS_3D.map((field) => {
              const options = listCanvasStyleModuleIds(field.slot);
              const current = s.form.modules[field.slot] ?? options[0] ?? "";
              return (
                <div key={field.slot} className="ks-theme-field">
                  <span>{t(field.labelKey)}</span>
                  <Select
                    value={current}
                    onValueChange={(next) => {
                      if (typeof next === "string") setThemeDraftModule(field.slot, next);
                    }}
                  >
                    <SelectTrigger
                      id={field.id}
                      data-theme-module={field.slot}
                      aria-label={t(field.labelKey)}
                    >
                      <SelectValue>{() => current}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {options.map((optId) => (
                        <SelectItem key={optId} value={optId}>
                          {optId}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              );
            })}
          </div>

          <div className="ks-theme-params" id="theme-custom-params">
            <span className="ks-theme-params-title">{t("themeCustom.params")}</span>
            {PARAM_GROUP_SLOTS_3D.map(({ slot, labelKey }) => {
              const moduleId = s.form.modules[slot] ?? "";
              const specs = listModuleParamSpecs(slot, moduleId);
              const slotValues = s.form.params[slot] ?? {};
              return (
                <details
                  key={slot}
                  className="ks-theme-param-group"
                  data-theme-params={slot}
                  hidden={specs.length === 0}
                >
                  <summary>{t(labelKey)}</summary>
                  <div className="ks-theme-param-rows">
                    {specs.map((spec) => {
                      const val = slotValues[spec.key] ?? spec.defaultValue;
                      return (
                        <label
                          key={spec.key}
                          className="ks-theme-param-row"
                          data-theme-param-slot={slot}
                          data-theme-param-key={spec.key}
                          data-theme-param-kind={spec.kind}
                        >
                          <span className="ks-theme-param-label">
                            {lang === "en" ? spec.label.en : spec.label.zh}
                          </span>
                          {spec.kind === "number" ? (
                            <>
                              <input
                                type="range"
                                className="ks-theme-param-range"
                                min={spec.min ?? 0}
                                max={spec.max ?? 1}
                                step={spec.step ?? 0.01}
                                value={Number(val)}
                                onChange={(ev) =>
                                  setThemeDraftParam(slot, spec.key, Number(ev.target.value))
                                }
                              />
                              <span className="ks-theme-param-value">
                                {formatNumber(Number(val))}
                              </span>
                            </>
                          ) : (
                            <input
                              type="color"
                              className="ks-theme-param-color"
                              value={String(val).toLowerCase()}
                              onChange={(ev) => setThemeDraftParam(slot, spec.key, ev.target.value)}
                            />
                          )}
                        </label>
                      );
                    })}
                  </div>
                </details>
              );
            })}
          </div>
        </div>

        {/* Panel 3: 2D Modules & Parameters */}
        <div
          className="ks-theme-tab-panel"
          id="theme-custom-panel-2d"
          role="tabpanel"
          aria-labelledby="theme-custom-tab-2d"
          hidden={customizeTab !== "2d"}
        >
          <div className="ks-theme-customize-grid ks-theme-customize-grid-2">
            {MODULE_FIELDS_2D.map((field) => {
              const options = listCanvasStyleModuleIds(field.slot);
              const current = s.form.modules[field.slot] ?? options[0] ?? "";
              return (
                <div key={field.slot} className="ks-theme-field">
                  <span>{t(field.labelKey)}</span>
                  <Select
                    value={current}
                    onValueChange={(next) => {
                      if (typeof next === "string") setThemeDraftModule(field.slot, next);
                    }}
                  >
                    <SelectTrigger
                      id={field.id}
                      data-theme-module={field.slot}
                      aria-label={t(field.labelKey)}
                    >
                      <SelectValue>{() => current}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {options.map((optId) => (
                        <SelectItem key={optId} value={optId}>
                          {optId}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              );
            })}
          </div>

          <div className="ks-theme-params" id="theme-custom-params-2d">
            <span className="ks-theme-params-title">{t("themeCustom.params")}</span>
            {PARAM_GROUP_SLOTS_2D.map(({ slot, labelKey }) => {
              const moduleId = s.form.modules[slot] ?? "";
              const specs = listModuleParamSpecs(slot, moduleId);
              const slotValues = s.form.params[slot] ?? {};
              return (
                <details
                  key={slot}
                  className="ks-theme-param-group"
                  data-theme-params={slot}
                  hidden={specs.length === 0}
                >
                  <summary>{t(labelKey)}</summary>
                  <div className="ks-theme-param-rows">
                    {specs.map((spec) => {
                      const val = slotValues[spec.key] ?? spec.defaultValue;
                      return (
                        <label
                          key={spec.key}
                          className="ks-theme-param-row"
                          data-theme-param-slot={slot}
                          data-theme-param-key={spec.key}
                          data-theme-param-kind={spec.kind}
                        >
                          <span className="ks-theme-param-label">
                            {lang === "en" ? spec.label.en : spec.label.zh}
                          </span>
                          {spec.kind === "number" ? (
                            <>
                              <input
                                type="range"
                                className="ks-theme-param-range"
                                min={spec.min ?? 0}
                                max={spec.max ?? 1}
                                step={spec.step ?? 0.01}
                                value={Number(val)}
                                onChange={(ev) =>
                                  setThemeDraftParam(slot, spec.key, Number(ev.target.value))
                                }
                              />
                              <span className="ks-theme-param-value">
                                {formatNumber(Number(val))}
                              </span>
                            </>
                          ) : (
                            <input
                              type="color"
                              className="ks-theme-param-color"
                              value={String(val).toLowerCase()}
                              onChange={(ev) => setThemeDraftParam(slot, spec.key, ev.target.value)}
                            />
                          )}
                        </label>
                      );
                    })}
                  </div>
                </details>
              );
            })}
          </div>
        </div>

        <div className="ks-theme-manage" id="theme-custom-manage" hidden={!showCustomManage}>
          <div className="ks-theme-manage-head">
            <span className="ks-theme-manage-label">{t("themeCustom.manage")}</span>
            <button
              type="button"
              className="ks-btn"
              id="theme-custom-rename-btn"
              onClick={() => {
                openThemeRenameRow();
                requestAnimationFrame(() => renameInputRef.current?.focus());
              }}
            >
              <span>{t("themeCustom.rename")}</span>
            </button>
            <button
              type="button"
              className="ks-btn"
              id="theme-custom-delete-btn"
              onClick={() => openThemeDeleteRow()}
            >
              <span>{t("themeCustom.delete")}</span>
            </button>
          </div>

          <div
            className="ks-theme-manage-confirm"
            id="theme-custom-rename-row"
            hidden={!showCustomManage || s.manageMode !== "rename"}
          >
            <input
              ref={renameInputRef}
              type="text"
              id="theme-custom-new-id"
              maxLength={40}
              autoComplete="off"
              spellCheck={false}
              placeholder="new-id"
              value={s.renameNewId}
              onChange={(ev) => setThemeRenameNewId(ev.target.value)}
            />
            <button
              type="button"
              className="ks-modal-cancel-btn"
              id="theme-custom-rename-cancel"
              onClick={() => closeThemeManageRow()}
            >
              <span>{t("modal.cancelBtn")}</span>
            </button>
            <button
              type="button"
              className="ks-btn"
              id="theme-custom-rename-confirm"
              disabled={s.busy}
              onClick={() => {
                void confirmRenameCustomTheme();
              }}
            >
              <span>{t("themeCustom.renameConfirm")}</span>
            </button>
          </div>

          <div
            className="ks-theme-manage-confirm"
            id="theme-custom-delete-row"
            hidden={!showCustomManage || s.manageMode !== "delete"}
          >
            <span className="ks-theme-manage-warning" id="theme-custom-delete-warning">
              {tf("themeCustom.deleteWarning", { name: baseLabel })}
            </span>
            <button
              type="button"
              className="ks-modal-cancel-btn"
              id="theme-custom-delete-cancel"
              onClick={() => closeThemeManageRow()}
            >
              <span>{t("modal.cancelBtn")}</span>
            </button>
            <button
              type="button"
              className="ks-btn ks-theme-delete-confirm"
              id="theme-custom-delete-confirm"
              disabled={s.busy}
              onClick={() => {
                void confirmDeleteCustomTheme();
              }}
            >
              <span>{t("themeCustom.deleteConfirm")}</span>
            </button>
          </div>
        </div>

        <div className="ks-theme-customize-actions">
          <span
            className="ks-theme-customize-status"
            id="theme-custom-status"
            data-tone={s.status.tone}
            role="status"
            aria-live="polite"
          >
            {s.status.message}
          </span>
          <button
            type="button"
            className="ks-modal-cancel-btn"
            id="theme-custom-cancel-btn"
            onClick={() => closeThemeCustomizePanel()}
          >
            <span>{t("modal.cancelBtn")}</span>
          </button>
          <button
            type="button"
            className="ks-modal-submit-btn"
            id="theme-custom-save"
            disabled={s.busy}
            onClick={() => {
              void saveCustomThemeDraft();
            }}
          >
            <span id="theme-custom-save-label">{customSaveLabel}</span>
          </button>
        </div>
      </div>
    </>
  );

  return inline ? content : createPortal(content, targetEl!);
}

// Keep unused type export guard clean
export const CANVAS_THEME_CUSTOMIZABLE_MODULES = CUSTOMIZABLE_THEME_MODULES;
export const CANVAS_THEME_CUSTOMIZABLE_TOKENS = CUSTOMIZABLE_THEME_TOKENS;
