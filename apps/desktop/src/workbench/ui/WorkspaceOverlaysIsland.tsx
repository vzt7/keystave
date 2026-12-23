// React Island for the full-stage empty-workspace overlay in `#unified-main-stage`:
// `#ks-empty-workspace-overlay` (`data-react-island="empty-workspace-overlay"`)
import { useLayoutEffect } from "react";
import { createPortal } from "react-dom";
import { Icon } from "#components/icon";
import { hooks } from "../core/hooks.ts";
import { t } from "../core/i18n.ts";
import { wb } from "../core/state.ts";
import { openCreateProjectModal, openRelocateProjectModal } from "../project/createProjectModal.ts";
import { useHudStore } from "./useHudStore.ts";

function EmptyWorkspaceOverlayIsland() {
  const storeSnap = useHudStore((s) => s.snapshot);
  useHudStore((s) => s.lang);
  const snap = storeSnap ?? wb.SNAP;

  const container =
    typeof document !== "undefined" ? document.getElementById("ks-empty-workspace-overlay") : null;

  const isOpen = snap ? snap.has_active_project === false : false;

  useLayoutEffect(() => {
    if (!container) return;
    container.hidden = !isOpen;
    container.setAttribute("data-open", isOpen ? "true" : "false");
  }, [container, isOpen]);

  if (!container) return null;

  const missingProjs = (snap?.projects ?? []).filter((p) => p.path_missing);

  return createPortal(
    <div className="ks-empty-workspace-card">
      <div className="ks-empty-workspace-head">
        <span className="ks-empty-workspace-badge">
          <i className="ks-empty-workspace-dot" />
          <span data-i18n="emptyWorkspace.badge">{t("emptyWorkspace.badge")}</span>
        </span>
      </div>
      <h2 className="ks-empty-workspace-title" data-i18n="emptyWorkspace.title">
        {t("emptyWorkspace.title")}
      </h2>
      <p className="ks-empty-workspace-desc" data-i18n="emptyWorkspace.desc">
        {t("emptyWorkspace.desc")}
      </p>
      <div className="ks-empty-workspace-actions">
        <button
          type="button"
          className="ks-modal-submit-btn"
          id="empty-workspace-open-btn"
          onClick={() => openCreateProjectModal()}
        >
          <Icon name="folderOpen" />
          <span data-i18n="emptyWorkspace.openFolderBtn">{t("emptyWorkspace.openFolderBtn")}</span>
        </button>
        <button
          type="button"
          className="ks-modal-cancel-btn"
          id="empty-workspace-agent-setup-btn"
          onClick={() =>
            hooks.openFirstRunOnboarding({ resetToFirstStep: true, source: "manual" })
          }
        >
          <Icon name="robot" />
          <span data-i18n="emptyWorkspace.agentSetupBtn">{t("emptyWorkspace.agentSetupBtn")}</span>
        </button>
      </div>
      <div
        className="ks-empty-missing-wrap"
        id="empty-workspace-missing-wrap"
        hidden={missingProjs.length === 0}
      >
        <div className="ks-empty-missing-header" data-i18n="emptyWorkspace.missingHeader">
          {t("emptyWorkspace.missingHeader")}
        </div>
        <div className="ks-empty-missing-list" id="empty-workspace-missing-list">
          {missingProjs.map((p) => (
            <div className="ks-empty-missing-row" key={p.project_id}>
              <div className="ks-empty-missing-info">
                <span className="ks-empty-missing-name">{p.name}</span>
                <span className="ks-empty-missing-path">{p.root_path || ""}</span>
              </div>
              <button
                type="button"
                className="ks-btn"
                data-relocate-proj={p.project_id}
                onClick={() => openRelocateProjectModal(p.project_id)}
              >
                {t("emptyWorkspace.relocateBtn")}
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>,
    container,
  );
}

export function WorkspaceOverlaysIsland() {
  return <EmptyWorkspaceOverlayIsland />;
}
