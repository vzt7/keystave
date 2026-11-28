// Topbar multi-app "Open With" Split Button, portaled dropdown menu, and project summary builder.
import { Icons } from "../../icons.ts";
import { escapeHtml, resolveOpenTargetIconSvg, showToast } from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { listOpenTargets, openProjectWithTarget, revealInFileManager } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import type { OpenTargetDescriptor, OpenTargetId, RuntimeSnapshot } from "../core/types.ts";
import { attachMenuHoverPill } from "../toolbar/customSelect.ts";
import {
  buildBrowserFallbackOpenTargets,
  formatOpenTargetCategoryHeading,
  formatOpenTargetMenuLabel,
  formatOpenTargetPrimaryLabel,
  formatOpenTargetPrimaryTitle,
  groupOpenTargets,
  isValidOpenTargetId,
  readPersistedOpenTargetId,
  resolvePreferredOpenTarget,
  writePersistedOpenTargetId,
} from "./openTargetsModel.ts";

const OPEN_TARGET_PORTAL_ID = "ks-open-target-portal";
let refreshTargetsSeq = 0;

export type ProjectSummarySnapshotInput = Pick<
  RuntimeSnapshot,
  | "active_project_id"
  | "active_project_root"
  | "active_file_path"
  | "active_file_content"
  | "projects"
  | "vault_files"
> & {
  active_mode?: string;
  scene?: Pick<RuntimeSnapshot["scene"], "nodes" | "edges">;
};

export function buildProjectSummaryMarkdown(
  snapshot: ProjectSummarySnapshotInput | null,
): string {
  if (!snapshot) {
    return "# Keystave Project Summary\n";
  }
  const activeProjId = snapshot.active_project_id || "project";
  const activeProj = snapshot.projects?.find((p) => p.project_id === activeProjId);
  const projTitle = activeProj?.name || activeProjId;
  const projMode = activeProj?.mode || snapshot.active_mode || "universal_core";
  const projRoot = activeProj?.root_path || snapshot.active_project_root || "";
  const files = snapshot.vault_files ?? [];
  const sourceFiles = files.filter(
    (f) => f.kind === "source" || f.rel_path.startsWith("sources/"),
  );
  const caseFiles = files.filter((f) => f.kind === "case");
  const principleFiles = files.filter((f) => f.kind === "principle");

  const mainNodes = (snapshot.scene?.nodes ?? []).filter((n) => n.branch_id === "main");
  const activeNodes = mainNodes.filter((n) => n.status === "active").length;
  const staleNodes = mainNodes.filter((n) => n.status === "stale").length;
  const falsifiedNodes = mainNodes.filter((n) => n.status === "falsified").length;

  const lines: string[] = [
    "---",
    `project_id: ${activeProjId}`,
    `project_name: "${projTitle.replace(/"/g, '\\"')}"`,
    `mode: ${projMode}`,
    ...(projRoot ? [`root_path: "${projRoot.replace(/"/g, '\\"')}"`] : []),
    `source_count: ${sourceFiles.length}`,
    `case_count: ${caseFiles.length}`,
    `principle_count: ${principleFiles.length}`,
    `node_counts: { active: ${activeNodes}, stale: ${staleNodes}, falsified: ${falsifiedNodes} }`,
    "---",
    "",
    `# ${projTitle}`,
    "",
  ];

  if (activeProj?.description) {
    lines.push(activeProj.description.trim(), "");
  }

  if (caseFiles.length > 0) {
    lines.push("## Cases", ...caseFiles.map((f) => `- \`${f.rel_path}\` — ${f.title}`), "");
  }
  if (principleFiles.length > 0) {
    lines.push(
      "## Principles",
      ...principleFiles.map((f) => `- \`${f.rel_path}\` — ${f.title}`),
      "",
    );
  }
  if (sourceFiles.length > 0) {
    lines.push("## Sources", ...sourceFiles.map((f) => `- \`${f.rel_path}\` — ${f.title}`), "");
  }

  if (snapshot.active_file_path && snapshot.active_file_content?.trim()) {
    lines.push(
      `## Active Document (\`${snapshot.active_file_path}\`)`,
      "",
      snapshot.active_file_content.trim(),
      "",
    );
  }

  return lines.join("\n");
}

function getEffectiveOpenTargets(): OpenTargetDescriptor[] {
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
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below for restricted WebView clipboard contexts.
    }
  }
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

function ensureOpenTargetPortalEl(): HTMLElement {
  let portal = document.getElementById(OPEN_TARGET_PORTAL_ID);
  if (!portal) {
    portal = document.createElement("div");
    portal.id = OPEN_TARGET_PORTAL_ID;
    portal.className = "ks-custom-select-portal ks-open-target-portal";
    portal.setAttribute("role", "menu");
    document.body.appendChild(portal);
    attachMenuHoverPill(portal, ".ks-open-target-option");

    portal.addEventListener("mousedown", (ev) => {
      ev.stopPropagation();
    });
    portal.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const targetBtn = (ev.target as HTMLElement | null)?.closest<HTMLElement>(
        "[data-open-target-id], [data-action], [data-plugin-exporter-id]",
      );
      if (!targetBtn) return;

      const exporterId = targetBtn.dataset.pluginExporterId;
      if (exporterId) {
        closeOpenTargetMenu();
        if (!wb.pluginHost || wb.SNAP?.has_active_project === false) {
          showToast(t("top.noActiveProject"), "INFO");
          return;
        }
        void wb.pluginHost.runVaultExporter(exporterId).then(async (res) => {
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
        });
        return;
      }

      const action = targetBtn.dataset.action;
      if (action === "copy-path") {
        closeOpenTargetMenu();
        const root = getActiveProjectRootForCopy();
        if (!root) {
          showToast(t("top.noActiveProject"), "INFO");
          return;
        }
        void copyTextToClipboard(root).then((ok) => {
          if (ok) {
            showToast(tf("top.copyPathToast", { path: root }), "COPY");
          } else {
            showToast(tf("top.openTargetErrorToast", { message: "Clipboard unavailable" }), "ERROR");
          }
        });
        return;
      }

      const targetId = targetBtn.dataset.openTargetId;
      if (isValidOpenTargetId(targetId)) {
        void launchProjectWithTarget(targetId, true);
      }
    });
  }
  return portal;
}

function renderOpenTargetPortalContents(portal: HTMLElement): void {
  const targets = getEffectiveOpenTargets();
  const activeTarget = resolvePreferredOpenTarget(targets, readPersistedOpenTargetId());
  const groups = groupOpenTargets(targets);

  const groupHtml = groups
    .map((group, idx) => {
      const divider = idx > 0 ? `<div class="ks-open-target-sep"></div>` : "";
      const heading = `<div class="ks-open-target-group-label">${escapeHtml(
        formatOpenTargetCategoryHeading(group.category, wb.currentLang),
      )}</div>`;
      const itemsHtml = group.items
        .map((item) => {
          const isSelected = item.id === activeTarget.id;
          return `<button type="button" class="ks-cs-option ks-open-target-option${
            isSelected ? " selected" : ""
          }" data-open-target-id="${escapeHtml(item.id)}" role="menuitemradio" aria-checked="${
            isSelected ? "true" : "false"
          }"><span class="ks-open-target-option-left"><span class="ks-open-target-option-icon" aria-hidden="true">${resolveOpenTargetIconSvg(
            item.id,
          )}</span><span class="ks-cs-option-label">${escapeHtml(
            formatOpenTargetMenuLabel(item, wb.currentLang),
          )}</span></span><span class="ks-cs-option-check" aria-hidden="true">${Icons.check}</span></button>`;
        })
        .join("");
      return `${divider}${heading}${itemsHtml}`;
    })
    .join("");

  const exporters = wb.pluginHost?.listVaultExporters() ?? [];
  const exporterSection =
    exporters.length > 0
      ? `<div class="ks-open-target-sep"></div><div class="ks-open-target-group-label">${escapeHtml(
          wb.currentLang === "zh" ? "插件导出" : "Plugin Exporters",
        )}</div>${exporters
          .map(
            (exp) =>
              `<button type="button" class="ks-cs-option ks-open-target-option" data-plugin-exporter-id="${escapeHtml(
                exp.id,
              )}" role="menuitem"><span class="ks-open-target-option-left"><span class="ks-open-target-option-icon" aria-hidden="true">${Icons.fileText}</span><span class="ks-cs-option-label">${escapeHtml(
                exp.label,
              )}</span></span></button>`,
          )
          .join("")}`
      : "";

  const copyFooter = `<div class="ks-open-target-sep"></div><button type="button" class="ks-cs-option ks-open-target-option" data-action="copy-path" role="menuitem"><span class="ks-open-target-option-left"><span class="ks-open-target-option-icon" aria-hidden="true">${Icons.copy}</span><span class="ks-cs-option-label">${escapeHtml(
    t("top.copyProjectPath"),
  )}</span></span></button>`;

  portal.innerHTML = `${groupHtml}${exporterSection}${copyFooter}`;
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
      wb.openTargets =
        detected.length > 0 ? detected : buildBrowserFallbackOpenTargets();
    }
  } catch {
    if (seq !== refreshTargetsSeq) return;
    wb.openTargets = buildBrowserFallbackOpenTargets();
  }
  syncOpenTargetPrimaryButton();
  if (wb.openTargetsMenuOpen) {
    const portal = document.getElementById(OPEN_TARGET_PORTAL_ID);
    if (portal) {
      renderOpenTargetPortalContents(portal);
    }
  }
}

export function isOpenTargetMenuOpen(): boolean {
  return wb.openTargetsMenuOpen;
}

export function openTargetMenuContains(target: HTMLElement | null): boolean {
  if (!target) return false;
  return Boolean(
    target.closest(`#${OPEN_TARGET_PORTAL_ID}`) ||
      target.closest("#top-open-target-split"),
  );
}

export function closeOpenTargetMenu(): void {
  wb.openTargetsMenuOpen = false;
  const portal = document.getElementById(OPEN_TARGET_PORTAL_ID);
  portal?.classList.remove("open");
  const splitEl = document.getElementById("top-open-target-split");
  splitEl?.removeAttribute("data-menu-open");
  const menuBtn = document.getElementById("top-open-target-menu-btn");
  menuBtn?.setAttribute("aria-expanded", "false");
}

function positionOpenTargetPortal(portal: HTMLElement, anchorEl: HTMLElement): void {
  const anchorRect = anchorEl.getBoundingClientRect();
  portal.style.left = "0px";
  portal.style.top = "0px";
  const menuRect = portal.getBoundingClientRect();
  const menuWidth = Math.max(menuRect.width, 204);
  const menuHeight = Math.min(menuRect.height || 240, window.innerHeight - 16);

  const left = Math.max(
    8,
    Math.min(anchorRect.right - menuWidth, window.innerWidth - menuWidth - 8),
  );
  const top = Math.max(
    8,
    Math.min(anchorRect.bottom + 5, window.innerHeight - menuHeight - 8),
  );
  portal.style.left = `${Math.round(left)}px`;
  portal.style.top = `${Math.round(top)}px`;
}

export function openOpenTargetMenu(): void {
  if (wb.SNAP?.has_active_project === false) return;
  const splitEl = document.getElementById("top-open-target-split");
  const menuBtn = document.getElementById("top-open-target-menu-btn");
  if (!splitEl || !menuBtn) return;

  const portal = ensureOpenTargetPortalEl();
  renderOpenTargetPortalContents(portal);
  wb.openTargetsMenuOpen = true;
  splitEl.setAttribute("data-menu-open", "true");
  menuBtn.setAttribute("aria-expanded", "true");
  positionOpenTargetPortal(portal, splitEl);
  requestAnimationFrame(() => {
    if (wb.openTargetsMenuOpen) {
      portal.classList.add("open");
    }
  });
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
