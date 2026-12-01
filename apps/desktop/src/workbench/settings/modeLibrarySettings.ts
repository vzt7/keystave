// Pure `.ts` store & controller for `<SettingsModeLibraryIsland />` (`workbench/ui/SettingsModeLibraryIsland.tsx`).
// Handles mode library CRUD, YAML draft validation/preview, and quick-classification of unclassified kinds.
import { createStore } from "zustand/vanilla";
import { showToast } from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { callIpcResult } from "../core/ipc.ts";
import { openActionConfirmModal } from "../core/modals.ts";
import { wb } from "../core/state.ts";
import type {
  ModeChangePreview,
  ModeDraftValidation,
  ModeLibraryEntry,
  NodeClass,
} from "../core/types.ts";

export const AUTHORED_MODE_CLASSES: readonly NodeClass[] = [
  "evidence",
  "claim",
  "question",
  "option",
  "decision",
  "outcome",
  "goal",
  "principle",
];

export interface ModeLibraryStoreState {
  entries: ModeLibraryEntry[];
  selectedModeId: string;
  editorOpen: boolean;
  yamlDraft: string;
  lastValidation: ModeDraftValidation | null;
  lastPreview: ModeChangePreview | null;
  revision: number;
}

function createInitialModeLibraryState(): ModeLibraryStoreState {
  return {
    entries: [],
    selectedModeId: "",
    editorOpen: false,
    yamlDraft: "",
    lastValidation: null,
    lastPreview: null,
    revision: 0,
  };
}

export const modeLibraryStore = createStore<ModeLibraryStoreState>()(() =>
  createInitialModeLibraryState(),
);

let previewTimer: ReturnType<typeof setTimeout> | null = null;

export function modeClassLabel(cls: NodeClass): string {
  const translated = t(`legend.class.${cls}`);
  return translated !== `legend.class.${cls}` ? translated : cls;
}

export function modeSourceBadgeLabel(source: string): string {
  if (source === "user") return t("modeLib.sourceUser");
  if (source === "project") return t("modeLib.sourceProject");
  return t("modeLib.sourceBuiltin");
}

function buildStarterCustomDraft(baseEntry?: ModeLibraryEntry): string {
  const schema = wb.SNAP?.active_mode_schema;
  const srcId = baseEntry?.id || schema?.id || "universal_core";
  if (baseEntry?.raw_yaml && baseEntry.source === "user") {
    return baseEntry.raw_yaml;
  }
  const suffix = Math.random().toString(36).slice(2, 6);
  return [
    "schema: 1",
    `id: custom_${srcId}_${suffix}`,
    `extends: ${srcId}`,
    `name: { zh: 我的定制场景 (${suffix}), en: Custom Mode (${suffix}) }`,
    "description: { zh: 从模板复制并自定义的场景词汇, en: Customized vocabulary extending a mode }",
    "kinds:",
    "  # 示例（请按需修改 / replace with your own terms）:",
    "  # 关键信号: { class: evidence, label: { zh: 关键信号, en: Key Signal } }",
    "",
  ].join("\n");
}

async function fetchModeLibraryFromHost(): Promise<ModeLibraryEntry[]> {
  if (typeof window === "undefined") return modeLibraryStore.getState().entries;
  const { result, error } = await callIpcResult("list_mode_library", {});
  if (!error && result && typeof result === "object") {
    const raw = (result as { modes?: unknown }).modes;
    if (Array.isArray(raw)) {
      const entries = raw as ModeLibraryEntry[];
      modeLibraryStore.setState((prev) => ({
        entries,
        selectedModeId: prev.selectedModeId || wb.SNAP?.active_mode_schema?.id || "decision_os",
        revision: prev.revision + 1,
      }));
      return entries;
    }
  }
  return modeLibraryStore.getState().entries;
}

export async function runModeDraftValidationAndPreview(
  explicitYaml?: string,
): Promise<ModeDraftValidation | null> {
  const rawYaml = explicitYaml ?? modeLibraryStore.getState().yamlDraft;
  if (!rawYaml.trim()) {
    modeLibraryStore.setState({ lastValidation: null, lastPreview: null });
    return null;
  }
  const valRes = await callIpcResult("validate_mode_draft", { yaml: rawYaml });
  const val = valRes.result as ModeDraftValidation | null;
  let preview: ModeChangePreview | null = null;
  if (val && val.valid && wb.SNAP?.has_active_project !== false) {
    const prevRes = await callIpcResult("preview_mode_change", {
      mode_id: val.id || "",
      yaml: rawYaml,
    });
    preview = (prevRes.result as ModeChangePreview | null) ?? null;
  }
  modeLibraryStore.setState({ lastValidation: val, lastPreview: preview });
  return val;
}

export function loadEntryIntoModeYamlEditor(
  entry: ModeLibraryEntry | undefined,
  openEditor = true,
): void {
  const nextYaml = entry?.raw_yaml || buildStarterCustomDraft(entry);
  modeLibraryStore.setState((prev) => ({
    editorOpen: openEditor ? true : prev.editorOpen,
    yamlDraft: nextYaml,
  }));
  void runModeDraftValidationAndPreview(nextYaml);
}

export function selectModeLibraryEntry(id: string): void {
  const prev = modeLibraryStore.getState();
  const entry = prev.entries.find((e) => e.id === id);
  const shouldOpen = prev.editorOpen || entry?.source === "user";
  modeLibraryStore.setState({ selectedModeId: id });
  loadEntryIntoModeYamlEditor(entry, shouldOpen);
}

export function toggleModeYamlEditor(): void {
  const prev = modeLibraryStore.getState();
  const willOpen = !prev.editorOpen;
  if (!willOpen) {
    modeLibraryStore.setState({ editorOpen: false });
    return;
  }
  if (!prev.yamlDraft.trim()) {
    const activeId = prev.selectedModeId || wb.SNAP?.active_mode_schema?.id;
    const entry = prev.entries.find((e) => e.id === activeId);
    loadEntryIntoModeYamlEditor(entry, true);
  } else {
    modeLibraryStore.setState({ editorOpen: true });
  }
}

export function startSaveCurrentModeDraft(): void {
  const activeId = wb.SNAP?.active_mode_schema?.id || "decision_os";
  const entry = modeLibraryStore.getState().entries.find((e) => e.id === activeId);
  loadEntryIntoModeYamlEditor(entry ? { ...entry, source: "builtin" } : undefined, true);
}

export function startNewModeDraft(): void {
  modeLibraryStore.setState({ selectedModeId: "" });
  loadEntryIntoModeYamlEditor(undefined, true);
}

export function setModeYamlDraft(yaml: string): void {
  modeLibraryStore.setState({ yamlDraft: yaml });
  if (previewTimer !== null) {
    clearTimeout(previewTimer);
    previewTimer = null;
  }
  if (typeof window !== "undefined") {
    previewTimer = setTimeout(() => {
      previewTimer = null;
      void runModeDraftValidationAndPreview();
    }, 220);
  }
}

export async function saveModeYamlToLibrary(): Promise<void> {
  const rawYaml = modeLibraryStore.getState().yamlDraft;
  if (!rawYaml.trim()) return;
  const { result, error } = await callIpcResult("save_mode_to_library", { yaml: rawYaml });
  if (error) {
    showToast(error, "MODE");
    return;
  }
  const payload = result as { entry?: ModeLibraryEntry; modes?: ModeLibraryEntry[] } | null;
  let nextEntries = modeLibraryStore.getState().entries;
  if (Array.isArray(payload?.modes)) {
    nextEntries = payload.modes;
  } else {
    nextEntries = await fetchModeLibraryFromHost();
  }
  const nextSelected = payload?.entry?.id || modeLibraryStore.getState().selectedModeId || "custom";
  modeLibraryStore.setState((prev) => ({
    entries: nextEntries,
    selectedModeId: nextSelected,
    revision: prev.revision + 1,
  }));
  await runModeDraftValidationAndPreview();
  showToast(tf("modeLib.savedToast", { id: nextSelected }), "MODE");
}

export async function applyModeDraftToProject(): Promise<void> {
  if (!wb.SNAP || wb.SNAP.has_active_project === false) return;
  const s = modeLibraryStore.getState();
  const rawYaml = s.yamlDraft;
  const editorActive = Boolean(s.editorOpen && rawYaml.trim());
  let modeId = s.selectedModeId || wb.SNAP.active_mode_schema?.id || "decision_os";
  let customYaml: string | undefined;

  if (editorActive) {
    const val = await runModeDraftValidationAndPreview(rawYaml);
    if (!val || !val.valid || !val.id) {
      showToast(val?.errors?.[0] || "Invalid mode YAML", "MODE");
      return;
    }
    modeId = val.id;
    customYaml = rawYaml;
  }

  const { error } = await callIpcResult("apply_mode_to_project", {
    mode_id: modeId,
    ...(customYaml ? { yaml: customYaml } : {}),
  });
  if (error) {
    showToast(error, "MODE");
    return;
  }
  modeLibraryStore.setState({ selectedModeId: modeId });
  await refreshModeLibrarySettingsUi(true);
  showToast(tf("modeLib.appliedToast", { id: modeId }), "MODE");
}

export function requestDeleteSelectedMode(): void {
  const s = modeLibraryStore.getState();
  const targetId = s.selectedModeId;
  const entry = s.entries.find((e) => e.id === targetId && e.source === "user");
  if (!entry) return;
  openActionConfirmModal({
    actionKey: `delete-mode:${targetId}`,
    tone: "danger",
    title: tf("modeLib.deleteTitle", { id: targetId }),
    description: tf("modeLib.deleteDesc", { id: targetId }),
    targetBadge: modeSourceBadgeLabel("user"),
    targetDetail: `~/.keystave/modes/${targetId}.yml`,
    confirmLabel: t("modeLib.deleteBtn"),
    onConfirm: async () => {
      const { result, error } = await callIpcResult("delete_mode_from_library", {
        mode_id: targetId,
      });
      if (error) {
        showToast(error, "MODE");
        return;
      }
      const modes = (result as { modes?: ModeLibraryEntry[] } | null)?.modes;
      const nextEntries = Array.isArray(modes) ? modes : await fetchModeLibraryFromHost();
      modeLibraryStore.setState((prev) => ({
        entries: nextEntries,
        selectedModeId: wb.SNAP?.active_mode_schema?.id || "decision_os",
        editorOpen: false,
        revision: prev.revision + 1,
      }));
      showToast(tf("modeLib.deletedToast", { id: targetId }), "MODE");
    },
  });
}

export async function classifyUnclassifiedKind(
  kind: string,
  targetClass: NodeClass,
  aliasToKind?: string,
): Promise<void> {
  if (!kind) return;
  const cleanAlias = aliasToKind?.trim() || undefined;
  const { error } = await callIpcResult("classify_unclassified_kind", {
    kind,
    target_class: targetClass,
    ...(cleanAlias ? { alias_to_kind: cleanAlias } : {}),
  });
  if (error) {
    showToast(error, "MODE");
    return;
  }
  await refreshModeLibrarySettingsUi(true);
  showToast(tf("modeLib.classifiedToast", { kind, cls: modeClassLabel(targetClass) }), "MODE");
}

export async function refreshModeLibrarySettingsUi(fetchHost = true): Promise<void> {
  if (fetchHost) {
    await fetchModeLibraryFromHost();
  }
  syncModeLibrarySettings();
}

export function syncModeLibrarySettings(): void {
  modeLibraryStore.setState((prev) => ({
    selectedModeId: prev.selectedModeId || wb.SNAP?.active_mode_schema?.id || "decision_os",
    revision: prev.revision + 1,
  }));
}

export function resetModeLibraryStoreForTest(): void {
  if (previewTimer !== null) {
    clearTimeout(previewTimer);
    previewTimer = null;
  }
  modeLibraryStore.setState(createInitialModeLibraryState(), true);
}
