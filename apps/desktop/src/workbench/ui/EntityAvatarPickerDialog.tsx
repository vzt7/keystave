import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import { Button } from "#components/ui/button";
import { useSlidingTabIndicator } from "#hooks/useSlidingTabIndicator";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "#components/ui/dialog";
import {
  DEFAULT_ENTITY_AVATAR_STYLE_ID,
  ENTITY_AVATAR_PRESET_SEEDS,
  ENTITY_AVATAR_STYLES,
  type EntityAvatarSelection,
  type EntityAvatarStyleId,
  isDefaultEntityAvatarSelection,
  normalizeEntitySeed,
  renderEntityAvatarDataUri,
  resolveEntityAvatarChoice,
} from "../../entityAvatar.ts";
import { dialogStore } from "../core/dialogStore.ts";
import { showToast } from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { wb } from "../core/state.ts";
import {
  getEntityAvatarSelection,
  setEntityAvatarSelection,
} from "../sidebar/entityAvatarStore.ts";
import { useHudStore } from "./useHudStore.ts";

const BUILTIN_PICKER_SLOTS: ReadonlyArray<string | null> = [null, ...ENTITY_AVATAR_PRESET_SEEDS];

export function EntityAvatarPickerDialog() {
  const dialog = useStore(dialogStore, (s) => s.entityAvatarPicker);
  const hudLang = useHudStore((s) => s.lang);
  const snap = useHudStore((s) => s.snapshot);

  const effectiveProjectId = dialog.projectId || snap?.active_project_id || wb.SNAP?.active_project_id || "";
  const cleanEntity = normalizeEntitySeed(dialog.entityName || "entity");

  const [activeStyleId, setActiveStyleId] = useState<EntityAvatarStyleId>(
    DEFAULT_ENTITY_AVATAR_STYLE_ID,
  );
  const [draftSelection, setDraftSelection] = useState<EntityAvatarSelection>({
    styleId: DEFAULT_ENTITY_AVATAR_STYLE_ID,
    presetSeed: null,
  });

  useEffect(() => {
    if (!dialog.open || !dialog.entityName) return;
    const saved = getEntityAvatarSelection(effectiveProjectId, dialog.entityName);
    const initial: EntityAvatarSelection = saved ?? {
      styleId: DEFAULT_ENTITY_AVATAR_STYLE_ID,
      presetSeed: null,
    };
    setActiveStyleId(initial.styleId);
    setDraftSelection(initial);
  }, [dialog.open, dialog.seq, dialog.entityName, effectiveProjectId]);

  const lang = hudLang ?? wb.currentLang;
  const zh = lang === "zh";
  const styleTabsRef = useRef<HTMLDivElement | null>(null);

  useSlidingTabIndicator(
    styleTabsRef,
    {
      isVisible: dialog.open,
      activeSelector: ".ks-avatar-style-tab.active",
      axis: "both",
    },
    [activeStyleId, dialog.open, lang],
  );

  const savedSelection = dialog.open
    ? getEntityAvatarSelection(effectiveProjectId, dialog.entityName)
    : null;
  const resolvedDraft = resolveEntityAvatarChoice(cleanEntity, draftSelection);
  const previewUri = dialog.open ? renderEntityAvatarDataUri(cleanEntity, 44, draftSelection) : "";
  const draftStyleSpec =
    ENTITY_AVATAR_STYLES.find((s) => s.id === resolvedDraft.styleId) ?? ENTITY_AVATAR_STYLES[0];
  const draftStyleLabel = zh ? draftStyleSpec.labelZh : draftStyleSpec.labelEn;
  const isDraftDefault = isDefaultEntityAvatarSelection(draftSelection);
  const isSavedDefault = isDefaultEntityAvatarSelection(savedSelection);

  const commitSelection = (next: EntityAvatarSelection | null, toastKind: "save" | "reset") => {
    if (!dialog.entityName) return;
    setEntityAvatarSelection(effectiveProjectId, dialog.entityName, next);
    dialogStore.getState().closeEntityAvatarPicker();
    showToast(
      toastKind === "reset"
        ? tf("entities.avatarResetToast", { name: cleanEntity })
        : tf("entities.avatarSavedToast", { name: cleanEntity }),
      "ENTITY",
    );
  };

  const handleClose = () => {
    dialogStore.getState().closeEntityAvatarPicker();
  };

  const handleApply = () => {
    commitSelection(draftSelection, isDraftDefault ? "reset" : "save");
  };

  const handleReset = () => {
    commitSelection(null, "reset");
  };

  return (
    <Dialog
      open={dialog.open}
      onOpenChange={(open) => {
        if (!open) handleClose();
      }}
    >
      <DialogContent
        id="ks-entity-avatar-modal"
        data-entity-avatar-dialog="true"
        data-target-entity={cleanEntity}
        className="sm:max-w-[520px]"
      >
        <DialogHeader>
          <DialogTitle id="entity-avatar-modal-title">
            {t("entities.avatarModalTitle")}
          </DialogTitle>
        </DialogHeader>

        {dialog.open ? (
          <div className="ks-avatar-picker-body">
            <div className="ks-avatar-picker-preview">
              <span
                className="ks-avatar-picker-preview-frame"
                data-avatar-style={`dicebear-${resolvedDraft.styleId}`}
                data-entity-seed={resolvedDraft.seed}
              >
                <img
                  className="ks-entity-avatar-svg"
                  src={previewUri}
                  width={44}
                  height={44}
                  alt=""
                  draggable={false}
                />
              </span>
              <div className="ks-avatar-picker-preview-meta">
                <div className="ks-avatar-picker-entity-name">@{cleanEntity}</div>
                <div className="ks-avatar-picker-preview-sub">
                  <span
                    className={`ks-avatar-picker-status-dot${resolvedDraft.isCustom ? " is-custom" : ""}`}
                    aria-hidden="true"
                  />
                  <span>
                    {draftStyleLabel}
                    {lang === "zh" ? "（" : " ("}
                    {resolvedDraft.isCustom
                      ? t("entities.avatarCustomBadge")
                      : t("entities.avatarAutoBadge")}
                    {lang === "zh" ? "）" : ")"}
                  </span>
                </div>
              </div>
            </div>

            <div className="ks-avatar-picker-section">
              <div className="ks-avatar-picker-label">{t("entities.avatarStyleLabel")}</div>
              <div
                ref={styleTabsRef}
                className="ks-avatar-picker-styles"
                role="tablist"
                aria-label={t("entities.avatarStyleLabel")}
              >
                <span className="ks-tab-slider ks-avatar-style-slider" data-slot="tab-slider" aria-hidden="true" />
                {ENTITY_AVATAR_STYLES.map((spec) => {
                  const isTabActive = activeStyleId === spec.id;
                  const tabUri = renderEntityAvatarDataUri(cleanEntity, 16, {
                    styleId: spec.id,
                    presetSeed: null,
                  });
                  return (
                    <button
                      key={spec.id}
                      type="button"
                      role="tab"
                      aria-selected={isTabActive}
                      className={`ks-avatar-style-tab${isTabActive ? " active" : ""}`}
                      data-avatar-style-tab={spec.id}
                      onClick={() => setActiveStyleId(spec.id)}
                    >
                      <span className="ks-avatar-style-thumb">
                        <img
                          className="ks-entity-avatar-svg"
                          src={tabUri}
                          width={16}
                          height={16}
                          alt=""
                          draggable={false}
                        />
                      </span>
                      <span>{zh ? spec.labelZh : spec.labelEn}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="ks-avatar-picker-section">
              <div className="ks-avatar-picker-label">{t("entities.avatarGridLabel")}</div>
              <div
                className="ks-avatar-picker-grid"
                role="radiogroup"
                aria-label={t("entities.avatarGridLabel")}
              >
                {BUILTIN_PICKER_SLOTS.map((presetSeed, idx) => {
                  const candidate: EntityAvatarSelection = {
                    styleId: activeStyleId,
                    presetSeed,
                  };
                  const isSelected =
                    draftSelection.styleId === activeStyleId &&
                    draftSelection.presetSeed === presetSeed;
                  const slotUri = renderEntityAvatarDataUri(cleanEntity, 36, candidate);
                  const slotTitle =
                    presetSeed === null
                      ? t("entities.avatarAutoSlotTitle")
                      : tf("entities.avatarPresetSlotTitle", { index: idx });
                  const slotKey = `${activeStyleId}:${presetSeed ?? "__auto__"}`;
                  return (
                    <button
                      key={slotKey}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      aria-label={slotTitle}
                      title={slotTitle}
                      className={`ks-avatar-tile${isSelected ? " active" : ""}`}
                      data-avatar-option-style={activeStyleId}
                      data-avatar-option-seed={presetSeed ?? "__auto__"}
                      onClick={() => setDraftSelection(candidate)}
                      onDoubleClick={() =>
                        commitSelection(
                          candidate,
                          isDefaultEntityAvatarSelection(candidate) ? "reset" : "save",
                        )
                      }
                    >
                      <span className="ks-avatar-tile-media">
                        <img
                          className="ks-entity-avatar-svg"
                          src={slotUri}
                          width={36}
                          height={36}
                          alt=""
                          draggable={false}
                        />
                      </span>
                      {presetSeed === null ? (
                        <span
                          className="ks-avatar-tile-auto-dot"
                          title={t("entities.avatarAutoSlotTitle")}
                          aria-hidden="true"
                        />
                      ) : null}
                      {isSelected ? (
                        <span className="ks-avatar-tile-check" aria-hidden="true">
                          <Icon name="check" />
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        ) : null}

        <DialogFooter className="ks-avatar-picker-footer">
          <Button
            id="reset-entity-avatar-btn"
            type="button"
            variant="outline"
            disabled={isDraftDefault && isSavedDefault}
            onClick={handleReset}
          >
            {t("entities.avatarResetBtn")}
          </Button>
          <div className="ks-avatar-picker-footer-right">
            <Button
              id="cancel-entity-avatar-btn"
              type="button"
              variant="outline"
              onClick={handleClose}
            >
              {t("modal.cancelBtn")}
            </Button>
            <Button
              id="apply-entity-avatar-btn"
              type="button"
              variant="default"
              onClick={handleApply}
            >
              {t("entities.avatarApplyBtn")}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
