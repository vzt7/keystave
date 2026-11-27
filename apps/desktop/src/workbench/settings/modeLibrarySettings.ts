// Domain Mode & Vocabulary Library panel inside `#ks-settings-modal` (`data-settings-pane="workspace"`),
// plus Quick-Classify controls for `unclassified` node tags (`AGENTS.md` §1, `docs/standards/schemas-and-modes.md`).
import { escapeHtml, showToast } from "../core/dom.ts";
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

const AUTHORED_CLASSES: readonly NodeClass[] = [
  "evidence",
  "claim",
  "question",
  "option",
  "decision",
  "outcome",
  "goal",
  "principle",
];

let cachedModeLibrary: ModeLibraryEntry[] = [];
let selectedModeId = "";
let previewTimer: number | null = null;
let lastValidation: ModeDraftValidation | null = null;
let lastPreview: ModeChangePreview | null = null;

function classLabel(cls: NodeClass): string {
  const translated = t(`legend.class.${cls}`);
  return translated !== `legend.class.${cls}` ? translated : cls;
}

function localizedName(entry: ModeLibraryEntry): string {
  const lang = wb.currentLang === "en" ? "en" : "zh";
  return (lang === "en" ? entry.name?.en || entry.name?.zh : entry.name?.zh || entry.name?.en) || entry.id;
}

function localizedDesc(entry: ModeLibraryEntry): string {
  const lang = wb.currentLang === "en" ? "en" : "zh";
  return (
    (lang === "en"
      ? entry.description?.en || entry.description?.zh
      : entry.description?.zh || entry.description?.en) || ""
  );
}

function sourceBadgeLabel(source: string): string {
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
  if (typeof window === "undefined") return cachedModeLibrary;
  const { result, error } = await callIpcResult("list_mode_library", {});
  if (!error && result && typeof result === "object") {
    const raw = (result as { modes?: unknown }).modes;
    if (Array.isArray(raw)) {
      cachedModeLibrary = raw as ModeLibraryEntry[];
    }
  }
  return cachedModeLibrary;
}

function renderUnclassifiedQuickClassify(): void {
  if (typeof document === "undefined") return;
  const strip = document.getElementById("mode-unclassified-strip");
  const titleEl = document.getElementById("mode-unclassified-title");
  const listEl = document.getElementById("mode-unclassified-list");
  if (!strip || !listEl) return;

  const items = wb.SNAP?.overview?.unclassified_kinds ?? [];
  if (!wb.SNAP || wb.SNAP.has_active_project === false || items.length === 0) {
    strip.hidden = true;
    listEl.innerHTML = "";
    return;
  }

  strip.hidden = false;
  if (titleEl) {
    titleEl.textContent = tf("modeLib.unclassifiedTitle", { n: items.length });
  }
  const activeKinds = Object.entries(wb.SNAP.active_mode_schema?.kinds ?? {});
  const aliasOptionsHtml = [
    `<option value="">${escapeHtml(t("modeLib.aliasNone"))}</option>`,
    ...activeKinds.map(
      ([k, spec]) =>
        `<option value="${escapeHtml(k)}" data-kind-class="${escapeHtml(spec.class)}">${escapeHtml(k)} (${escapeHtml(classLabel(spec.class))})</option>`,
    ),
  ].join("");

  const classOptionsHtml = AUTHORED_CLASSES.map(
    (cls) => `<option value="${cls}">${escapeHtml(classLabel(cls))} (${cls})</option>`,
  ).join("");

  listEl.innerHTML = items
    .map(
      (item) => `<div class="ks-mode-unc-row" data-unc-kind="${escapeHtml(item.kind)}">
        <div class="ks-mode-unc-meta">
          <code class="ks-mode-unc-tag">[${escapeHtml(item.kind)}]</code>
          <span class="ks-mode-unc-count">×${item.count}</span>
          <span class="ks-mode-unc-cases">${escapeHtml(item.case_ids.slice(0, 3).join(", "))}</span>
        </div>
        <div class="ks-mode-unc-controls">
          <select class="ks-mode-unc-class" aria-label="Target Class">${classOptionsHtml}</select>
          <select class="ks-mode-unc-alias" aria-label="Alias To Kind">${aliasOptionsHtml}</select>
          <button type="button" class="ks-btn" data-unc-classify-btn="true">${escapeHtml(t("modeLib.classifyBtn"))}</button>
        </div>
      </div>`,
    )
    .join("");
}

function renderModeLibraryGallery(): void {
  if (typeof document === "undefined") return;
  const listEl = document.getElementById("mode-library-list");
  const curNameEl = document.getElementById("mode-current-name");
  const curBadgeEl = document.getElementById("mode-current-badge");
  const delBtn = document.getElementById("mode-yaml-delete-btn") as HTMLButtonElement | null;
  if (!listEl) return;

  const activeMode = wb.SNAP?.active_mode_schema;
  const activeId = activeMode?.id || "decision_os";
  const entries = cachedModeLibrary;
  const activeEntry = entries.find((e) => e.id === activeId);

  if (curNameEl) {
    if (activeEntry) {
      curNameEl.textContent = `${localizedName(activeEntry)} (${activeEntry.id})`;
    } else if (activeMode) {
      const langName =
        wb.currentLang === "en"
          ? activeMode.name?.en || activeMode.name?.zh
          : activeMode.name?.zh || activeMode.name?.en;
      curNameEl.textContent = `${langName || activeId} (${activeId})`;
    } else {
      curNameEl.textContent = activeId;
    }
  }
  if (curBadgeEl) {
    const src = activeEntry?.source || "builtin";
    curBadgeEl.dataset.modeSource = src;
    curBadgeEl.textContent = sourceBadgeLabel(src);
  }

  if (!selectedModeId) {
    selectedModeId = activeId;
  }
  const chosenEntry = entries.find((e) => e.id === selectedModeId);
  if (delBtn) {
    delBtn.hidden = !(chosenEntry && chosenEntry.source === "user");
  }

  if (entries.length === 0) {
    listEl.innerHTML = "";
    return;
  }

  listEl.innerHTML = entries
    .map((entry) => {
      const isActive = entry.id === activeId;
      const isSelected = entry.id === selectedModeId;
      const src = entry.source || "builtin";
      return `<button type="button" class="ks-mode-lib-card${isActive ? " is-active" : ""}${isSelected ? " is-selected" : ""}" data-mode-lib-card="${escapeHtml(entry.id)}" data-mode-source="${escapeHtml(src)}" title="${escapeHtml(localizedDesc(entry))}">
        <div class="ks-mode-lib-card-top">
          <span class="ks-mode-lib-card-name">${escapeHtml(localizedName(entry))}</span>
          <span class="ks-mode-lib-source-pill" data-mode-source="${escapeHtml(src)}">${escapeHtml(sourceBadgeLabel(src))}</span>
        </div>
        <div class="ks-mode-lib-card-meta">
          <code>${escapeHtml(entry.id)}</code>
          <span>${entry.kind_count} kinds</span>
        </div>
      </button>`;
    })
    .join("");
}

function syncModePreviewStatusDom(): void {
  const statusEl = document.getElementById("mode-yaml-preview-status");
  if (!statusEl) return;
  if (!lastValidation) {
    statusEl.removeAttribute("data-state");
    statusEl.textContent = "";
    return;
  }
  if (!lastValidation.valid) {
    statusEl.setAttribute("data-state", "error");
    statusEl.textContent = lastValidation.errors.join(" · ");
    return;
  }
  const resolved = lastValidation.resolved;
  const clsCount = resolved
    ? new Set(Object.values(resolved.kinds ?? {}).map((k) => k.class)).size
    : 0;
  const kindCount = resolved ? Object.keys(resolved.kinds ?? {}).length : 0;
  const parts = [
    tf("agent.modeDraftValidOk", { classes: clsCount, kinds: kindCount }),
  ];
  if (lastPreview && lastPreview.valid && lastPreview.total_nodes > 0) {
    parts.push(
      tf("agent.modeDraftImpact", {
        newly: lastPreview.newly_classified,
        changed: lastPreview.class_changed,
      }),
    );
  }
  if (lastValidation.warnings.length > 0) {
    parts.push(lastValidation.warnings[0]);
  }
  statusEl.setAttribute("data-state", "ok");
  statusEl.textContent = parts.join(" · ");
}

async function runModeDraftValidationAndPreview(): Promise<ModeDraftValidation | null> {
  const textarea = document.getElementById("mode-yaml-textarea") as HTMLTextAreaElement | null;
  const rawYaml = textarea?.value ?? "";
  if (!rawYaml.trim()) {
    lastValidation = null;
    lastPreview = null;
    syncModePreviewStatusDom();
    return null;
  }
  const valRes = await callIpcResult("validate_mode_draft", { yaml: rawYaml });
  const val = valRes.result as ModeDraftValidation | null;
  lastValidation = val;
  if (val && val.valid && wb.SNAP?.has_active_project !== false) {
    const prevRes = await callIpcResult("preview_mode_change", {
      mode_id: val.id || "",
      yaml: rawYaml,
    });
    lastPreview = (prevRes.result as ModeChangePreview | null) ?? null;
  } else {
    lastPreview = null;
  }
  syncModePreviewStatusDom();
  return val;
}

function loadEntryIntoYamlEditor(entry: ModeLibraryEntry | undefined, openEditor = true): void {
  const panelEl = document.getElementById("mode-yaml-editor-panel");
  const textarea = document.getElementById("mode-yaml-textarea") as HTMLTextAreaElement | null;
  if (panelEl && openEditor) {
    panelEl.hidden = false;
  }
  if (textarea) {
    textarea.value = entry?.raw_yaml || buildStarterCustomDraft(entry);
    void runModeDraftValidationAndPreview();
  }
  const delBtn = document.getElementById("mode-yaml-delete-btn") as HTMLButtonElement | null;
  if (delBtn) {
    delBtn.hidden = !(entry && entry.source === "user");
  }
}

export async function refreshModeLibrarySettingsUi(fetchHost = true): Promise<void> {
  renderUnclassifiedQuickClassify();
  if (fetchHost) {
    await fetchModeLibraryFromHost();
  }
  renderModeLibraryGallery();
}

export function syncModeLibrarySettings(): void {
  renderUnclassifiedQuickClassify();
  renderModeLibraryGallery();
}

export function wireModeLibrarySettings(): void {
  const listEl = document.getElementById("mode-library-list");
  const panelEl = document.getElementById("mode-yaml-editor-panel");
  const textarea = document.getElementById("mode-yaml-textarea") as HTMLTextAreaElement | null;
  const saveCurrentBtn = document.getElementById("mode-save-current-btn");
  const newDraftBtn = document.getElementById("mode-new-draft-btn");
  const toggleYamlBtn = document.getElementById("mode-toggle-yaml-btn");
  const saveLibBtn = document.getElementById("mode-yaml-save-library-btn");
  const applyProjBtn = document.getElementById("mode-yaml-apply-project-btn");
  const deleteBtn = document.getElementById("mode-yaml-delete-btn");
  const uncListEl = document.getElementById("mode-unclassified-list");

  listEl?.addEventListener("click", (ev) => {
    const card = (ev.target as HTMLElement | null)?.closest<HTMLElement>("[data-mode-lib-card]");
    const id = card?.dataset.modeLibCard ?? "";
    if (!id) return;
    selectedModeId = id;
    const entry = cachedModeLibrary.find((e) => e.id === id);
    renderModeLibraryGallery();
    loadEntryIntoYamlEditor(entry, !panelEl?.hidden || entry?.source === "user");
  });

  toggleYamlBtn?.addEventListener("click", () => {
    if (!panelEl) return;
    const willOpen = panelEl.hidden;
    panelEl.hidden = !willOpen;
    if (willOpen && textarea && !textarea.value.trim()) {
      const entry = cachedModeLibrary.find((e) => e.id === (selectedModeId || wb.SNAP?.active_mode_schema?.id));
      loadEntryIntoYamlEditor(entry, true);
    }
  });

  saveCurrentBtn?.addEventListener("click", () => {
    const activeId = wb.SNAP?.active_mode_schema?.id || "decision_os";
    const entry = cachedModeLibrary.find((e) => e.id === activeId);
    loadEntryIntoYamlEditor(
      entry ? { ...entry, source: "builtin" } : undefined,
      true,
    );
  });

  newDraftBtn?.addEventListener("click", () => {
    selectedModeId = "";
    renderModeLibraryGallery();
    loadEntryIntoYamlEditor(undefined, true);
    textarea?.focus();
  });

  textarea?.addEventListener("input", () => {
    if (previewTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(previewTimer);
    }
    if (typeof window !== "undefined") {
      previewTimer = window.setTimeout(() => {
        previewTimer = null;
        void runModeDraftValidationAndPreview();
      }, 220);
    }
  });

  saveLibBtn?.addEventListener("click", async () => {
    const rawYaml = textarea?.value ?? "";
    if (!rawYaml.trim()) return;
    const { result, error } = await callIpcResult("save_mode_to_library", { yaml: rawYaml });
    if (error) {
      showToast(error, "MODE");
      return;
    }
    const payload = result as { entry?: ModeLibraryEntry; modes?: ModeLibraryEntry[] } | null;
    if (Array.isArray(payload?.modes)) {
      cachedModeLibrary = payload.modes;
    } else {
      await fetchModeLibraryFromHost();
    }
    if (payload?.entry?.id) {
      selectedModeId = payload.entry.id;
    }
    renderModeLibraryGallery();
    await runModeDraftValidationAndPreview();
    showToast(tf("modeLib.savedToast", { id: selectedModeId || "custom" }), "MODE");
  });

  applyProjBtn?.addEventListener("click", async () => {
    if (!wb.SNAP || wb.SNAP.has_active_project === false) return;
    const rawYaml = textarea?.value ?? "";
    const editorOpen = Boolean(panelEl && !panelEl.hidden && rawYaml.trim());
    let modeId = selectedModeId || wb.SNAP.active_mode_schema?.id || "decision_os";
    let customYaml: string | undefined;

    if (editorOpen) {
      const val = await runModeDraftValidationAndPreview();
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
    selectedModeId = modeId;
    await refreshModeLibrarySettingsUi(true);
    showToast(tf("modeLib.appliedToast", { id: modeId }), "MODE");
  });

  deleteBtn?.addEventListener("click", () => {
    const targetId = selectedModeId;
    const entry = cachedModeLibrary.find((e) => e.id === targetId && e.source === "user");
    if (!entry) return;
    openActionConfirmModal({
      actionKey: `delete-mode:${targetId}`,
      tone: "danger",
      title: tf("modeLib.deleteTitle", { id: targetId }),
      description: tf("modeLib.deleteDesc", { id: targetId }),
      targetBadge: sourceBadgeLabel("user"),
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
        cachedModeLibrary = Array.isArray(modes) ? modes : await fetchModeLibraryFromHost();
        selectedModeId = wb.SNAP?.active_mode_schema?.id || "decision_os";
        if (panelEl) panelEl.hidden = true;
        renderModeLibraryGallery();
        showToast(tf("modeLib.deletedToast", { id: targetId }), "MODE");
      },
    });
  });

  uncListEl?.addEventListener("change", (ev) => {
    const aliasSelect = (ev.target as HTMLElement | null)?.closest<HTMLSelectElement>(".ks-mode-unc-alias");
    if (!aliasSelect) return;
    const row = aliasSelect.closest<HTMLElement>("[data-unc-kind]");
    const classSelect = row?.querySelector<HTMLSelectElement>(".ks-mode-unc-class");
    const chosenOpt = aliasSelect.selectedOptions[0];
    const kindCls = chosenOpt?.dataset.kindClass;
    if (classSelect && kindCls) {
      classSelect.value = kindCls;
    }
  });

  uncListEl?.addEventListener("click", async (ev) => {
    const btn = (ev.target as HTMLElement | null)?.closest<HTMLElement>("[data-unc-classify-btn]");
    if (!btn) return;
    const row = btn.closest<HTMLElement>("[data-unc-kind]");
    const kind = row?.dataset.uncKind ?? "";
    const classSelect = row?.querySelector<HTMLSelectElement>(".ks-mode-unc-class");
    const aliasSelect = row?.querySelector<HTMLSelectElement>(".ks-mode-unc-alias");
    const targetClass = (classSelect?.value || "evidence") as NodeClass;
    const aliasToKind = aliasSelect?.value.trim() || undefined;
    if (!kind) return;

    const { error } = await callIpcResult("classify_unclassified_kind", {
      kind,
      target_class: targetClass,
      ...(aliasToKind ? { alias_to_kind: aliasToKind } : {}),
    });
    if (error) {
      showToast(error, "MODE");
      return;
    }
    await refreshModeLibrarySettingsUi(true);
    showToast(tf("modeLib.classifiedToast", { kind, cls: classLabel(targetClass) }), "MODE");
  });
}
