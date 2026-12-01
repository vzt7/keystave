// Pure `.ts` state store & controller for `<SettingsCanvasThemeIsland />` (`workbench/ui/SettingsCanvasThemeIsland.tsx`).
// Drives canvas theme gallery selection, live customize form drafting, and `save_canvas_theme` /
// `rename_canvas_theme` / `delete_canvas_theme` commands (`docs/modules/canvas-engine.md` §6.5).
import { createStore } from "zustand/vanilla";
import { getCanvasTheme, listCanvasThemes } from "../canvas/theme/themeRegistry.ts";
import type { CanvasThemeManifest, CanvasThemeParam } from "../canvas/theme/themeTypes.ts";
import { t, tf } from "../core/i18n.ts";
import { callIpcResult, type WorkbenchIpcPayloadMap } from "../core/ipc.ts";
import { openActionConfirmModal } from "../core/modals.ts";
import { wb } from "../core/state.ts";
import { getCanvasThemeLabel } from "../toolbar/toolbarUi.ts";
import { applyVisualTheme } from "../toolbar/viewControls.ts";
import {
  buildCanvasThemeDraft,
  draftName,
  isBuiltinThemeId,
  suggestCustomThemeId,
  THEME_ID,
  themeDraftFormFromTheme,
  themeParamValues,
  type CustomizableNumberToken,
  type CustomizableThemeModule,
  type CustomizableThemeToken,
  type ThemeDraftForm,
} from "./themeDraftModel.ts";

export interface CanvasThemeStatusState {
  message: string;
  tone: "info" | "error" | "ok";
}

export interface CanvasThemeSettingsStoreState {
  panelState: "closed" | "edit" | "create";
  formTouched: boolean;
  idTouched: boolean;
  filledFromId: string;
  prefilledId: string;
  form: ThemeDraftForm;
  manageMode: "none" | "rename" | "delete";
  renameNewId: string;
  status: CanvasThemeStatusState;
  busy: boolean;
  revision: number;
}

function createFormForTheme(
  theme: CanvasThemeManifest,
  panelState: "closed" | "edit" | "create",
): { form: ThemeDraftForm; prefilledId: string } {
  const displayName = getCanvasThemeLabel(theme.id);
  const baseForm = themeDraftFormFromTheme(theme, displayName);
  if (panelState === "edit") {
    return {
      form: { ...baseForm, name: displayName, id: theme.id },
      prefilledId: theme.id,
    };
  }
  if (panelState === "create") {
    return {
      form: { ...baseForm, name: "", id: "" },
      prefilledId: "",
    };
  }
  if (theme.source === "vault") {
    return {
      form: baseForm,
      prefilledId: baseForm.id,
    };
  }
  return {
    form: { ...baseForm, name: "", id: "" },
    prefilledId: "",
  };
}

function createInitialCanvasThemeState(): CanvasThemeSettingsStoreState {
  const initialTheme = getCanvasTheme(wb.SNAP?.active_theme_id);
  const { form, prefilledId } = createFormForTheme(initialTheme, "closed");
  return {
    panelState: "closed",
    formTouched: false,
    idTouched: false,
    filledFromId: initialTheme.id,
    prefilledId,
    form,
    manageMode: "none",
    renameNewId: "",
    status: { message: "", tone: "info" },
    busy: false,
    revision: 0,
  };
}

export const canvasThemeSettingsStore = createStore<CanvasThemeSettingsStoreState>()(() =>
  createInitialCanvasThemeState(),
);

function setStatus(message: string, tone: "info" | "error" | "ok"): void {
  canvasThemeSettingsStore.setState({ status: { message, tone } });
}

function applyBaseThemeToStore(
  theme: CanvasThemeManifest,
  nextPanelState?: "closed" | "edit" | "create",
): void {
  const prev = canvasThemeSettingsStore.getState();
  const mode = nextPanelState ?? prev.panelState;
  const { form, prefilledId } = createFormForTheme(theme, mode);
  canvasThemeSettingsStore.setState({
    panelState: mode,
    filledFromId: theme.id,
    prefilledId,
    idTouched: false,
    manageMode: "none",
    form,
  });
}

/** Syncs the canvas theme island when the snapshot, theme catalog, or language updates. */
export function syncCanvasThemeSettings(): void {
  const active = getCanvasTheme(wb.SNAP?.active_theme_id);
  const prev = canvasThemeSettingsStore.getState();
  if (!prev.formTouched && active.id !== prev.filledFromId) {
    applyBaseThemeToStore(active);
  }
  canvasThemeSettingsStore.setState((s) => ({ revision: s.revision + 1 }));
}

export function selectCanvasThemeCard(themeId: string): void {
  if (!themeId) return;
  const prev = canvasThemeSettingsStore.getState();
  canvasThemeSettingsStore.setState({ formTouched: false, idTouched: false });
  applyVisualTheme(themeId, true);
  if (prev.panelState === "edit") {
    applyBaseThemeToStore(getCanvasTheme(themeId), "edit");
  }
  syncCanvasThemeSettings();
}

export function toggleEditCurrentTheme(): boolean {
  const prev = canvasThemeSettingsStore.getState();
  if (prev.panelState === "edit") {
    closeThemeCustomizePanel();
    return false;
  }
  canvasThemeSettingsStore.setState({
    panelState: "edit",
    formTouched: false,
    idTouched: false,
    status: { message: "", tone: "info" },
    manageMode: "none",
  });
  applyBaseThemeToStore(getCanvasTheme(wb.SNAP?.active_theme_id), "edit");
  return true;
}

export function startNewCustomTheme(): void {
  const active = getCanvasTheme(wb.SNAP?.active_theme_id);
  const { form } = createFormForTheme(active, "create");
  canvasThemeSettingsStore.setState({
    panelState: "create",
    formTouched: true,
    idTouched: false,
    filledFromId: active.id,
    prefilledId: "",
    form: { ...form, name: "", id: "" },
    manageMode: "none",
    status: { message: "", tone: "info" },
  });
}

export function closeThemeCustomizePanel(): void {
  canvasThemeSettingsStore.setState({
    panelState: "closed",
    formTouched: false,
    idTouched: false,
    manageMode: "none",
    status: { message: "", tone: "info" },
  });
}

export function setThemeDraftName(name: string): void {
  const prev = canvasThemeSettingsStore.getState();
  const base = getCanvasTheme(prev.form.baseId);
  let nextId = prev.form.id;
  if (prev.panelState === "create" && !prev.idTouched) {
    const existingIds = listCanvasThemes().map((th) => th.id);
    nextId = suggestCustomThemeId(name, base.id, existingIds);
  }
  canvasThemeSettingsStore.setState({
    formTouched: true,
    form: { ...prev.form, name, id: nextId },
  });
}

export function setThemeDraftId(id: string): void {
  const prev = canvasThemeSettingsStore.getState();
  canvasThemeSettingsStore.setState({
    formTouched: true,
    idTouched: id.trim().length > 0,
    form: { ...prev.form, id },
  });
}

export function setThemeDraftBase(baseId: string): void {
  const prev = canvasThemeSettingsStore.getState();
  const nextBase = getCanvasTheme(baseId);
  const { form: baseForm, prefilledId } = createFormForTheme(nextBase, prev.panelState);
  if (prev.panelState === "create") {
    const currentName = prev.form.name;
    const nextId = prev.idTouched
      ? prev.form.id
      : suggestCustomThemeId(
          currentName,
          nextBase.id,
          listCanvasThemes().map((th) => th.id),
        );
    canvasThemeSettingsStore.setState({
      formTouched: true,
      filledFromId: nextBase.id,
      prefilledId,
      manageMode: "none",
      form: { ...baseForm, name: currentName, id: nextId },
    });
    return;
  }
  canvasThemeSettingsStore.setState({
    formTouched: true,
    filledFromId: nextBase.id,
    prefilledId,
    idTouched: false,
    manageMode: "none",
    form: baseForm,
  });
}

export function setThemeDraftToken(token: CustomizableThemeToken, value: string): void {
  const prev = canvasThemeSettingsStore.getState();
  canvasThemeSettingsStore.setState({
    formTouched: true,
    form: {
      ...prev.form,
      tokens: { ...prev.form.tokens, [token]: value.toLowerCase() },
    },
  });
}

export function setThemeDraftNumberToken(token: CustomizableNumberToken, value: number): void {
  const prev = canvasThemeSettingsStore.getState();
  canvasThemeSettingsStore.setState({
    formTouched: true,
    form: {
      ...prev.form,
      numberTokens: { ...prev.form.numberTokens, [token]: value },
    },
  });
}

export function setThemeDraftModule(slot: CustomizableThemeModule, moduleId: string): void {
  const prev = canvasThemeSettingsStore.getState();
  const base = getCanvasTheme(prev.form.baseId);
  const slotParams = themeParamValues(base, slot, moduleId);
  canvasThemeSettingsStore.setState({
    formTouched: true,
    form: {
      ...prev.form,
      modules: { ...prev.form.modules, [slot]: moduleId },
      params: { ...prev.form.params, [slot]: slotParams },
    },
  });
}

export function setThemeDraftParam(
  slot: CustomizableThemeModule,
  key: string,
  value: CanvasThemeParam,
): void {
  const prev = canvasThemeSettingsStore.getState();
  canvasThemeSettingsStore.setState({
    formTouched: true,
    form: {
      ...prev.form,
      params: {
        ...prev.form.params,
        [slot]: {
          ...(prev.form.params[slot] ?? {}),
          [key]: value,
        },
      },
    },
  });
}

async function runThemeCommand<
  K extends "save_canvas_theme" | "rename_canvas_theme" | "delete_canvas_theme",
>(command: K, payload: WorkbenchIpcPayloadMap[K], successMessage: string): Promise<void> {
  if (canvasThemeSettingsStore.getState().busy) return;
  canvasThemeSettingsStore.setState({
    busy: true,
    status: { message: t("themeCustom.saving"), tone: "info" },
  });
  try {
    const { error } = await callIpcResult(command, payload);
    if (error) {
      setStatus(tf("themeCustom.failed", { message: error }), "error");
    } else {
      canvasThemeSettingsStore.setState({
        panelState: "closed",
        formTouched: false,
        idTouched: false,
        filledFromId: "",
        manageMode: "none",
        status: { message: successMessage, tone: "ok" },
      });
      syncCanvasThemeSettings();
    }
  } catch (err) {
    setStatus(
      tf("themeCustom.failed", { message: err instanceof Error ? err.message : String(err) }),
      "error",
    );
  } finally {
    canvasThemeSettingsStore.setState({ busy: false });
  }
}

export async function saveCustomThemeDraft(): Promise<void> {
  const { form } = canvasThemeSettingsStore.getState();
  const result = buildCanvasThemeDraft(form, getCanvasTheme(form.baseId), listCanvasThemes());
  if (!result.draft) {
    setStatus(tf(result.errorKey, result.errorVars ?? {}), "error");
    return;
  }
  const updated = result.draft.extends === result.draft.id;
  await runThemeCommand(
    "save_canvas_theme",
    { theme: result.draft },
    tf(updated ? "themeCustom.updated" : "themeCustom.saved", { id: result.draft.id }),
  );
}

export function openThemeRenameRow(): void {
  const base = getCanvasTheme(canvasThemeSettingsStore.getState().form.baseId);
  canvasThemeSettingsStore.setState({ manageMode: "rename", renameNewId: base.id });
}

export function openThemeDeleteRow(): void {
  canvasThemeSettingsStore.setState({ manageMode: "delete" });
}

export function closeThemeManageRow(): void {
  canvasThemeSettingsStore.setState({ manageMode: "none" });
}

export function setThemeRenameNewId(value: string): void {
  canvasThemeSettingsStore.setState({ renameNewId: value });
}

export async function confirmRenameCustomTheme(): Promise<void> {
  const s = canvasThemeSettingsStore.getState();
  const newId = s.renameNewId.trim();
  if (!THEME_ID.test(newId)) {
    setStatus(t("themeCustom.errorId"), "error");
    return;
  }
  const base = getCanvasTheme(s.form.baseId);
  const name = s.form.name.trim();
  const renamedTo =
    name && name !== base.name.zh && name !== base.name.en ? draftName(name, base) : null;
  await runThemeCommand(
    "rename_canvas_theme",
    { theme_id: base.id, new_id: newId, name: renamedTo },
    tf("themeCustom.renamed", { id: newId }),
  );
}

export async function confirmDeleteCustomTheme(): Promise<void> {
  const base = getCanvasTheme(canvasThemeSettingsStore.getState().form.baseId);
  await runThemeCommand(
    "delete_canvas_theme",
    { theme_id: base.id },
    tf("themeCustom.deleted", { id: base.id }),
  );
}

export function requestResetModifiedBuiltinTheme(): void {
  const active = getCanvasTheme(wb.SNAP?.active_theme_id);
  if (!isBuiltinThemeId(active.id) || active.source !== "vault") return;
  const themeLabel = getCanvasThemeLabel(active.id);
  openActionConfirmModal({
    actionKey: `reset-canvas-theme::${active.id}`,
    tone: "warning",
    title: t("confirm.resetThemeTitle"),
    description: t("confirm.resetThemeDesc"),
    targetBadge: `${themeLabel} (${active.id})`,
    targetDetail: `.keystave/themes/${active.id}.json`,
    confirmLabel: t("confirm.resetThemeConfirmBtn"),
    onConfirm: async () => {
      await runThemeCommand(
        "delete_canvas_theme",
        { theme_id: active.id },
        tf("themeCustom.restored", { id: themeLabel }),
      );
    },
  });
}

export function resetCanvasThemeSettingsStoreForTest(): void {
  canvasThemeSettingsStore.setState(createInitialCanvasThemeState(), true);
}
