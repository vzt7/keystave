// Topbar multi-app "Open With" Split Button and store bridge for `<OpenTargetMenuIsland />`.
import { writeClipboardText } from "../core/clipboard.ts";
import { resolveOpenTargetIconSvg, showToast } from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { listOpenTargets, openProjectWithTarget, revealInFileManager } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import type { OpenTargetDescriptor, OpenTargetId } from "../core/types.ts";
import {
  buildBrowserFallbackOpenTargets,
  formatOpenTargetPrimaryLabel,
  formatOpenTargetPrimaryTitle,
  readPersistedOpenTargetId,
  resolvePreferredOpenTarget,
  writePersistedOpenTargetId,
} from "./openTargetsModel.ts";
import { openTargetMenuStore } from "./openTargetsStore.ts";

const OPEN_TARGET_PORTAL_ID = "ks-open-target-portal";
let refreshTargetsSeq = 0;

export function getEffectiveOpenTargets(): OpenTargetDescriptor[] {
  return wb.openTargets.length > 0 ? wb.openTargets : buildBrowserFallbackOpenTargets();
}

function getActiveProjectRootForCopy(): string {
  const activeId = wb.SNAP?.active_project_id;
  const activeProj = activeId
    ? wb.SNAP?.projects?.find((p) => p.project_id === activeId)
    : undefined;
  return (wb.SNAP?.active_project_root || activeProj?.root_path || "").trim();
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  if (await writeClipboardText(text)) return true;
  if (typeof document === "undefined") return false;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "true");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  textarea.style.pointerEvents = "none";
  document.body.appendChild(textarea);
  try {
    textarea.select();
    return typeof document.execCommand === "function" && document.execCommand("copy");
  } catch {
    return false;
  } finally {
    textarea.remove();
  }
}

export async function runPluginVaultExporter(exporterId: string): Promise<void> {
  closeOpenTargetMenu();
  if (!wb.pluginHost || wb.SNAP?.has_active_project === false) {
    showToast(t("top.noActiveProject"), "INFO");
    return;
  }
  const res = await wb.pluginHost.runVaultExporter(exporterId);
  if (res.error || !res.artifact) {
    showToast(
      res.error || (wb.currentLang === "zh" ? "插件导出失败" : "Plugin export failed"),
      "ERROR",
    );
    return;
  }
  const copied = await copyTextToClipboard(res.artifact.content);
  if (
    typeof document !== "undefined" &&
    typeof Blob !== "undefined" &&
    typeof URL !== "undefined" &&
    typeof URL.createObjectURL === "function"
  ) {
    try {
      const blob = new Blob([res.artifact.content], { type: res.artifact.mimeType });
      const href = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = href;
      a.download = res.artifact.filename;
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(href), 1000);
    } catch {
      // Webview download fallback: clipboard copy above already succeeded when supported.
    }
  }
  showToast(
    wb.currentLang === "zh"
      ? copied
        ? `已导出并复制 ${res.artifact.filename}`
        : `已生成导出 ${res.artifact.filename}`
      : copied
        ? `Exported & copied ${res.artifact.filename}`
        : `Exported ${res.artifact.filename}`,
    "EXPORT",
  );
}

export async function copyActiveProjectRootPath(): Promise<void> {
  closeOpenTargetMenu();
  const root = getActiveProjectRootForCopy();
  if (!root) {
    showToast(t("top.noActiveProject"), "INFO");
    return;
  }
  const ok = await copyTextToClipboard(root);
  if (ok) {
    showToast(tf("top.copyPathToast", { path: root }), "COPY");
  } else {
    showToast(tf("top.openTargetErrorToast", { message: "Clipboard unavailable" }), "ERROR");
  }
}

export function syncOpenTargetPrimaryButton(): void {
  const revealBtn = document.getElementById("top-reveal-project-btn") as HTMLButtonElement | null;
  if (!revealBtn) return;

  const preferred = resolvePreferredOpenTarget(
    getEffectiveOpenTargets(),
    readPersistedOpenTargetId(),
  );

  const iconSlot = revealBtn.querySelector<HTMLElement>(".ks-reveal-app-icon");
  if (iconSlot) {
    iconSlot.innerHTML = resolveOpenTargetIconSvg(preferred.id);
  }
  const labelSlot =
    revealBtn.querySelector<HTMLElement>(".ks-open-target-label") ??
    revealBtn.querySelector<HTMLElement>('[data-i18n="top.revealFolderBtn"]');
  if (labelSlot) {
    labelSlot.textContent = formatOpenTargetPrimaryLabel(preferred, wb.currentLang);
  }
  revealBtn.title = formatOpenTargetPrimaryTitle(preferred, wb.currentLang);
  revealBtn.dataset.targetId = preferred.id;
}

export async function refreshAvailableOpenTargets(): Promise<void> {
  const seq = ++refreshTargetsSeq;
  try {
    const detected = await listOpenTargets();
    if (seq !== refreshTargetsSeq) return;
    if (detected === null) {
      wb.openTargets = buildBrowserFallbackOpenTargets();
    } else {
      wb.openTargets = detected.length > 0 ? detected : buildBrowserFallbackOpenTargets();
    }
  } catch {
    if (seq !== refreshTargetsSeq) return;
    wb.openTargets = buildBrowserFallbackOpenTargets();
  }
  syncOpenTargetPrimaryButton();
  openTargetMenuStore.getState().bump();
}

export function isOpenTargetMenuOpen(): boolean {
  return wb.openTargetsMenuOpen;
}

export function openTargetMenuContains(target: Element | null): boolean {
  if (!target) return false;
  return Boolean(
    target.closest(`#${OPEN_TARGET_PORTAL_ID}`) || target.closest("#top-open-target-split"),
  );
}

export function closeOpenTargetMenu(): void {
  wb.openTargetsMenuOpen = false;
  openTargetMenuStore.getState().closeMenu();
  const splitEl = document.getElementById("top-open-target-split");
  splitEl?.removeAttribute("data-menu-open");
  const menuBtn = document.getElementById("top-open-target-menu-btn");
  menuBtn?.setAttribute("aria-expanded", "false");
}

export function openOpenTargetMenu(): void {
  if (wb.SNAP?.has_active_project === false) return;
  const splitEl = document.getElementById("top-open-target-split");
  const menuBtn = document.getElementById("top-open-target-menu-btn");
  if (!splitEl || !menuBtn) return;

  const anchorRect = splitEl.getBoundingClientRect();
  const winW = typeof window !== "undefined" ? window.innerWidth || 1280 : 1280;
  const winH = typeof window !== "undefined" ? window.innerHeight || 800 : 800;
  const approxWidth = 220;
  const approxHeight = 240;
  const left = Math.round(Math.max(8, Math.min(anchorRect.right - approxWidth, winW - approxWidth - 8)));
  const top = Math.round(Math.max(8, Math.min(anchorRect.bottom + 5, winH - approxHeight - 8)));

  wb.openTargetsMenuOpen = true;
  splitEl.setAttribute("data-menu-open", "true");
  menuBtn.setAttribute("aria-expanded", "true");
  openTargetMenuStore.getState().openMenu(left, top);
  void refreshAvailableOpenTargets();
}

export function toggleOpenTargetMenu(): void {
  if (wb.openTargetsMenuOpen) {
    closeOpenTargetMenu();
  } else {
    openOpenTargetMenu();
  }
}

export async function launchProjectWithTarget(
  targetId: OpenTargetId,
  rememberChoice: boolean,
): Promise<void> {
  if (wb.SNAP?.has_active_project === false) return;
  closeOpenTargetMenu();

  if (rememberChoice) {
    writePersistedOpenTargetId(targetId);
    syncOpenTargetPrimaryButton();
  }

  try {
    const outcome = await openProjectWithTarget(targetId);
    if (!outcome) {
      await revealInFileManager();
      return;
    }
    if (outcome.target_id === "obsidian" && outcome.obsidian_vault_registered === false) {
      showToast(t("top.obsidianUnregisteredHint"), "OBSIDIAN");
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    showToast(tf("top.openTargetErrorToast", { message }), "ERROR");
    void refreshAvailableOpenTargets();
  }
}

export function wireProjectTopbarActions(): void {
  const revealBtn = document.getElementById("top-reveal-project-btn");
  if (revealBtn) {
    revealBtn.onclick = () => {
      if (wb.SNAP?.has_active_project === false) return;
      const preferred = resolvePreferredOpenTarget(
        getEffectiveOpenTargets(),
        readPersistedOpenTargetId(),
      );
      void launchProjectWithTarget(preferred.id, false);
    };
  }

  const menuBtn = document.getElementById("top-open-target-menu-btn");
  if (menuBtn) {
    menuBtn.onclick = (ev) => {
      ev.stopPropagation();
      if (wb.SNAP?.has_active_project === false) return;
      toggleOpenTargetMenu();
    };
  }

  syncOpenTargetPrimaryButton();
  void refreshAvailableOpenTargets();
}
