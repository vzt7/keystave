// React Island for the topbar "Open With" portaled menu (`#ks-open-target-portal`).
import { Fragment, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import { hudPortalContainer } from "#lib/portal";
import { resolveOpenTargetIconName } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { wb } from "../core/state.ts";
import {
  formatOpenTargetCategoryHeading,
  formatOpenTargetMenuLabel,
  groupOpenTargets,
  readPersistedOpenTargetId,
  resolvePreferredOpenTarget,
} from "../project/openTargetsModel.ts";
import { openTargetMenuStore } from "../project/openTargetsStore.ts";
import {
  copyActiveProjectRootPath,
  getEffectiveOpenTargets,
  launchProjectWithTarget,
  runPluginVaultExporter,
} from "../project/projectExport.ts";
import { glideMenuHoverPillToItem } from "../toolbar/customSelect.ts";
import { useHudStore } from "./useHudStore.ts";

export function OpenTargetMenuIsland() {
  const open = useStore(openTargetMenuStore, (s) => s.open);
  const left = useStore(openTargetMenuStore, (s) => s.left);
  const top = useStore(openTargetMenuStore, (s) => s.top);
  const revision = useStore(openTargetMenuStore, (s) => s.revision);
  const lang = useHudStore((s) => s.lang);
  useHudStore((s) => s.snapshot);

  const menuRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const portal = menuRef.current;
    if (!portal || !open) return;
    const anchorEl = document.getElementById("top-open-target-split");
    if (!anchorEl) return;
    const anchorRect = anchorEl.getBoundingClientRect();
    const menuRect = portal.getBoundingClientRect();
    const menuWidth = Math.max(menuRect.width, 204);
    const menuHeight = Math.min(menuRect.height || 240, window.innerHeight - 16);
    const nextLeft = Math.max(
      8,
      Math.min(anchorRect.right - menuWidth, window.innerWidth - menuWidth - 8),
    );
    const nextTop = Math.max(
      8,
      Math.min(anchorRect.bottom + 5, window.innerHeight - menuHeight - 8),
    );
    portal.style.left = `${Math.round(nextLeft)}px`;
    portal.style.top = `${Math.round(nextTop)}px`;
  }, [open, revision, lang]);

  const portalHost = hudPortalContainer() ?? (typeof document !== "undefined" ? document.body : null);
  if (!portalHost || !open) return null;

  const targets = getEffectiveOpenTargets();
  const activeTarget = resolvePreferredOpenTarget(targets, readPersistedOpenTargetId());
  const groups = groupOpenTargets(targets);
  const exporters = wb.pluginHost?.listVaultExporters() ?? [];

  const handlePointerMove = (target: EventTarget | null) => {
    const portal = menuRef.current;
    if (!portal || !(target instanceof HTMLElement)) return;
    const item = target.closest<HTMLElement>(".ks-open-target-option");
    if (item && portal.contains(item)) {
      glideMenuHoverPillToItem(portal, item);
    }
  };

  return createPortal(
    <div
      ref={menuRef}
      id="ks-open-target-portal"
      className="ks-custom-select-portal ks-open-target-portal open"
      role="menu"
      data-has-hover-pill="true"
      data-react-island="open-target-menu"
      style={{ left: `${left}px`, top: `${top}px` }}
      onMouseDown={(ev) => ev.stopPropagation()}
      onClick={(ev) => ev.stopPropagation()}
      onPointerOver={(ev) => handlePointerMove(ev.target)}
      onMouseOver={(ev) => handlePointerMove(ev.target)}
      onMouseLeave={() => {
        if (menuRef.current) glideMenuHoverPillToItem(menuRef.current, null);
      }}
    >
      <div className="ks-menu-hover-pill" aria-hidden="true" />
      {groups.map((group, idx) => (
        <Fragment key={group.category}>
          {idx > 0 ? <div className="ks-open-target-sep" /> : null}
          <div className="ks-open-target-group-label">
            {formatOpenTargetCategoryHeading(group.category, lang)}
          </div>
          {group.items.map((item) => {
            const isSelected = item.id === activeTarget.id;
            return (
              <button
                key={item.id}
                type="button"
                className={`ks-cs-option ks-open-target-option${isSelected ? " selected" : ""}`}
                data-open-target-id={item.id}
                role="menuitemradio"
                aria-checked={isSelected ? "true" : "false"}
                onClick={() => void launchProjectWithTarget(item.id, true)}
              >
                <span className="ks-open-target-option-left">
                  <span className="ks-open-target-option-icon" aria-hidden="true">
                    <Icon name={resolveOpenTargetIconName(item.id)} />
                  </span>
                  <span className="ks-cs-option-label">
                    {formatOpenTargetMenuLabel(item, lang)}
                  </span>
                </span>
                <span className="ks-cs-option-check" aria-hidden="true">
                  <Icon name="check" />
                </span>
              </button>
            );
          })}
        </Fragment>
      ))}
      {exporters.length > 0 ? (
        <>
          <div className="ks-open-target-sep" />
          <div className="ks-open-target-group-label">
            {lang === "zh" ? "插件导出" : "Plugin Exporters"}
          </div>
          {exporters.map((exp) => (
            <button
              key={exp.id}
              type="button"
              className="ks-cs-option ks-open-target-option"
              data-plugin-exporter-id={exp.id}
              role="menuitem"
              onClick={() => void runPluginVaultExporter(exp.id)}
            >
              <span className="ks-open-target-option-left">
                <span className="ks-open-target-option-icon" aria-hidden="true">
                  <Icon name="fileText" />
                </span>
                <span className="ks-cs-option-label">{exp.label}</span>
              </span>
            </button>
          ))}
        </>
      ) : null}
      <div className="ks-open-target-sep" />
      <button
        type="button"
        className="ks-cs-option ks-open-target-option"
        data-action="copy-path"
        role="menuitem"
        onClick={() => void copyActiveProjectRootPath()}
      >
        <span className="ks-open-target-option-left">
          <span className="ks-open-target-option-icon" aria-hidden="true">
            <Icon name="copy" />
          </span>
          <span className="ks-cs-option-label">{t("top.copyProjectPath")}</span>
        </span>
      </button>
    </div>,
    portalHost,
  );
}
