import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { t, tf } from "../core/i18n.ts";
import { wb } from "../core/state.ts";
import type { ModeLibraryEntry, NodeClass } from "../core/types.ts";
import {
  applyModeDraftToProject,
  AUTHORED_MODE_CLASSES,
  classifyUnclassifiedKind,
  modeClassLabel,
  modeLibraryStore,
  modeSourceBadgeLabel,
  requestDeleteSelectedMode,
  saveModeYamlToLibrary,
  selectModeLibraryEntry,
  setModeYamlDraft,
  startNewModeDraft,
  startSaveCurrentModeDraft,
  toggleModeYamlEditor,
} from "../settings/modeLibrarySettings.ts";
import { useHudStore } from "./useHudStore.ts";

function localizedModeName(entry: ModeLibraryEntry, lang: "zh" | "en"): string {
  return (
    (lang === "en" ? entry.name?.en || entry.name?.zh : entry.name?.zh || entry.name?.en) ||
    entry.id
  );
}

function localizedModeDesc(entry: ModeLibraryEntry, lang: "zh" | "en"): string {
  return (
    (lang === "en"
      ? entry.description?.en || entry.description?.zh
      : entry.description?.zh || entry.description?.en) || ""
  );
}

export function SettingsModeLibraryIsland({
  inline = false,
  container,
}: {
  inline?: boolean;
  container?: HTMLElement | null;
}) {
  const storeSnap = useHudStore((s) => s.snapshot);
  const hudLang = useHudStore((s) => s.lang);
  const s = useStore(modeLibraryStore);
  const snap = storeSnap ?? wb.SNAP;
  const lang = wb.currentLang === "en" ? "en" : hudLang === "en" ? "en" : "zh";

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [uncDrafts, setUncDrafts] = useState<
    Record<string, { targetClass: NodeClass; aliasToKind: string }>
  >({});

  const targetEl = inline
    ? null
    : (container ??
      (typeof document !== "undefined"
        ? document.getElementById("settings-mode-library-group")
        : null));
  if (!inline && !targetEl) return null;

  const activeMode = snap?.active_mode_schema;
  const activeId = activeMode?.id || "decision_os";
  const effectiveSelectedId = s.selectedModeId || activeId;
  const activeEntry = s.entries.find((e) => e.id === activeId);
  const chosenEntry = s.entries.find((e) => e.id === effectiveSelectedId);
  const canDeleteSelected = Boolean(chosenEntry && chosenEntry.source === "user");

  const isExpanded = expanded || s.editorOpen;

  let currentModeLabel = activeId;
  if (activeEntry) {
    currentModeLabel = localizedModeName(activeEntry, lang);
  } else if (activeMode) {
    const langName =
      lang === "en"
        ? activeMode.name?.en || activeMode.name?.zh
        : activeMode.name?.zh || activeMode.name?.en;
    currentModeLabel = langName || activeId;
  }
  const currentSource = activeEntry?.source || "builtin";

  const unclassifiedItems =
    snap && snap.has_active_project !== false ? (snap.overview?.unclassified_kinds ?? []) : [];
  const activeKinds = Object.entries(snap?.active_mode_schema?.kinds ?? {});

  let statusState: "ok" | "error" | undefined;
  let statusText = "";
  if (s.lastValidation) {
    if (!s.lastValidation.valid) {
      statusState = "error";
      statusText = s.lastValidation.errors.join(lang === "zh" ? "；" : "; ");
    } else {
      const resolved = s.lastValidation.resolved;
      const clsCount = resolved
        ? new Set(Object.values(resolved.kinds ?? {}).map((k) => k.class)).size
        : 0;
      const kindCount = resolved ? Object.keys(resolved.kinds ?? {}).length : 0;
      const parts = [tf("agent.modeDraftValidOk", { classes: clsCount, kinds: kindCount })];
      if (s.lastPreview && s.lastPreview.valid && s.lastPreview.total_nodes > 0) {
        parts.push(
          tf("agent.modeDraftImpact", {
            newly: s.lastPreview.newly_classified,
            changed: s.lastPreview.class_changed,
          }),
        );
      }
      if (s.lastValidation.warnings.length > 0) {
        parts.push(s.lastValidation.warnings[0]!);
      }
      statusState = "ok";
      statusText = parts.join(lang === "zh" ? "；" : "; ");
    }
  }

  const content = (
    <>
      <div className="ks-settings-group-bar" id="mode-library-action-bar">
        <div className="ks-theme-action-info">
          <span className="ks-settings-group-title">{t("settings.groupModeLibrary")}</span>
          <span className="ks-theme-action-sep" aria-hidden="true">/</span>
          <span className="ks-theme-action-name" id="mode-current-name">
            {currentModeLabel !== activeId ? (
              <>
                {currentModeLabel}
                <code className="ks-mode-current-id">{activeId}</code>
              </>
            ) : (
              activeId
            )}
          </span>
          <span
            className="ks-theme-mode-badge"
            id="mode-current-badge"
            data-mode-source={currentSource}
          >
            {modeSourceBadgeLabel(currentSource)}
          </span>
        </div>
        <div className="ks-theme-action-btns">
          <button
            type="button"
            className="ks-btn ks-settings-ghost-btn ks-mode-lib-expand-btn"
            id="mode-library-expand-btn"
            aria-expanded={isExpanded ? "true" : "false"}
            onClick={() => {
              if (isExpanded) {
                if (s.editorOpen) toggleModeYamlEditor();
                setExpanded(false);
              } else {
                setExpanded(true);
              }
            }}
          >
            <span>{isExpanded ? t("modeLib.collapseBtn") : t("modeLib.manageBtn")}</span>
            <svg
              className="ks-svg-icon"
              width="12"
              height="12"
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
        </div>
      </div>

      <div
        className="ks-mode-unc-strip"
        id="mode-unclassified-strip"
        hidden={unclassifiedItems.length === 0}
      >
        <div className="ks-mode-unc-head">
          <span className="ks-settings-title" id="mode-unclassified-title">
            {unclassifiedItems.length > 0
              ? tf("modeLib.unclassifiedTitle", { n: unclassifiedItems.length })
              : t("modeLib.unclassifiedTitle")}
          </span>
          <span className="ks-settings-desc">{t("modeLib.unclassifiedDesc")}</span>
        </div>
        <div className="ks-mode-unc-list" id="mode-unclassified-list">
          {unclassifiedItems.map((item) => {
            const draft = uncDrafts[item.kind] ?? {
              targetClass: "evidence" as NodeClass,
              aliasToKind: "",
            };
            return (
              <div key={item.kind} className="ks-mode-unc-row" data-unc-kind={item.kind}>
                <div className="ks-mode-unc-meta">
                  <code className="ks-mode-unc-tag">[{item.kind}]</code>
                  <span className="ks-mode-unc-count">×{item.count}</span>
                  <span className="ks-mode-unc-cases">{item.case_ids.slice(0, 3).join(", ")}</span>
                </div>
                <div className="ks-mode-unc-controls">
                  <select
                    className="ks-mode-unc-class"
                    aria-label="Target Class"
                    value={draft.targetClass}
                    onChange={(ev) =>
                      setUncDrafts((prev) => ({
                        ...prev,
                        [item.kind]: {
                          ...draft,
                          targetClass: ev.target.value as NodeClass,
                        },
                      }))
                    }
                  >
                    {AUTHORED_MODE_CLASSES.map((cls) => (
                      <option key={cls} value={cls}>
                        {modeClassLabel(cls)} ({cls})
                      </option>
                    ))}
                  </select>
                  <select
                    className="ks-mode-unc-alias"
                    aria-label="Alias To Kind"
                    value={draft.aliasToKind}
                    onChange={(ev) => {
                      const nextAlias = ev.target.value;
                      const matched = activeKinds.find(([k]) => k === nextAlias);
                      const nextClass = (matched?.[1]?.class as NodeClass | undefined) ?? draft.targetClass;
                      setUncDrafts((prev) => ({
                        ...prev,
                        [item.kind]: {
                          targetClass: nextClass,
                          aliasToKind: nextAlias,
                        },
                      }));
                    }}
                  >
                    <option value="">{t("modeLib.aliasNone")}</option>
                    {activeKinds.map(([k, spec]) => (
                      <option key={k} value={k} data-kind-class={spec.class}>
                        {k} ({modeClassLabel(spec.class)})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="ks-btn"
                    data-unc-classify-btn="true"
                    onClick={() => {
                      void classifyUnclassifiedKind(
                        item.kind,
                        draft.targetClass,
                        draft.aliasToKind,
                      );
                    }}
                  >
                    {t("modeLib.classifyBtn")}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="ks-mode-lib-collapse" data-expanded={isExpanded ? "true" : "false"}>
        <div className="ks-mode-lib-collapse-inner">
          <div className="ks-mode-lib-toolbar">
            <button
              type="button"
              className="ks-btn ks-settings-ghost-btn"
              id="mode-save-current-btn"
              onClick={() => startSaveCurrentModeDraft()}
            >
              <span>{t("modeLib.saveCurrentBtn")}</span>
            </button>
            <button
              type="button"
              className="ks-btn ks-settings-ghost-btn"
              id="mode-new-draft-btn"
              onClick={() => {
                startNewModeDraft();
                requestAnimationFrame(() => textareaRef.current?.focus());
              }}
            >
              <span>{t("modeLib.newDraftBtn")}</span>
            </button>
            <button
              type="button"
              className="ks-btn ks-settings-ghost-btn"
              id="mode-toggle-yaml-btn"
              onClick={() => toggleModeYamlEditor()}
            >
              <span>{t("modeLib.toggleYamlBtn")}</span>
            </button>
          </div>

          <div
          className="ks-mode-lib-grid"
          id="mode-library-list"
          role="listbox"
          data-hover-pill="exempt"
          aria-label="Mode Library"
        >
            {s.entries.map((entry) => {
              const isActive = entry.id === activeId;
              const isSelected = entry.id === effectiveSelectedId;
              const src = entry.source || "builtin";
              return (
                <button
                  key={entry.id}
                  type="button"
                  className={`ks-mode-lib-card${isActive ? " is-active" : ""}${
                    isSelected ? " is-selected" : ""
                  }`}
                  data-mode-lib-card={entry.id}
                  data-mode-source={src}
                  title={localizedModeDesc(entry, lang)}
                  onClick={() => selectModeLibraryEntry(entry.id)}
                >
                  <div className="ks-mode-lib-card-top">
                    <span className="ks-mode-lib-card-name">{localizedModeName(entry, lang)}</span>
                    <span className="ks-mode-lib-source-pill" data-mode-source={src}>
                      {modeSourceBadgeLabel(src)}
                    </span>
                  </div>
                  <div className="ks-mode-lib-card-meta">
                    <code>{entry.id}</code>
                    <span>{entry.kind_count} kinds</span>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="ks-mode-yaml-editor" id="mode-yaml-editor-panel" hidden={!s.editorOpen}>
            <textarea
              ref={textareaRef}
              id="mode-yaml-textarea"
              rows={8}
              spellCheck={false}
              placeholder={t("modeLib.yamlPlaceholder")}
              value={s.yamlDraft}
              onChange={(ev) => setModeYamlDraft(ev.target.value)}
            />
            <div className="ks-mode-yaml-foot">
              <span
                className="ks-mode-yaml-status"
                id="mode-yaml-preview-status"
                data-state={statusState}
                role="status"
                aria-live="polite"
              >
                {statusText}
              </span>
              <div className="ks-mode-yaml-actions">
                <button
                  type="button"
                  className="ks-btn ks-settings-ghost-btn"
                  id="mode-yaml-delete-btn"
                  hidden={!canDeleteSelected}
                  onClick={() => requestDeleteSelectedMode()}
                >
                  <span>{t("modeLib.deleteBtn")}</span>
                </button>
                <button
                  type="button"
                  className="ks-btn"
                  id="mode-yaml-save-library-btn"
                  onClick={() => {
                    void saveModeYamlToLibrary();
                  }}
                >
                  <span>{t("modeLib.saveLibBtn")}</span>
                </button>
                <button
                  type="button"
                  className="ks-modal-submit-btn"
                  id="mode-yaml-apply-project-btn"
                  onClick={() => {
                    void applyModeDraftToProject();
                  }}
                >
                  <span>{t("modeLib.applyProjBtn")}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );

  return inline ? content : createPortal(content, targetEl!);
}
