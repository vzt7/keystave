import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import { hudPortalContainer } from "#lib/portal";
import {
  cleanNodeIdOf,
  fileBaseName,
  findSnapNode,
  formatDocHumanTitle,
  formatNodeHumanBadge,
  formatNodeHumanSummary,
} from "../core/dom.ts";
import { hooks } from "../core/hooks.ts";
import { t } from "../core/i18n.ts";
import { wb } from "../core/state.ts";
import { drawerStore } from "../drawer/drawerStore.ts";
import { parseSourceCitationSpec } from "../editor/citationModel.ts";
import { activeProjectDisplayLabel, vaultPathLabel } from "../editor/createDocModel.ts";
import {
  closeSourceExtractConfirmPopover,
  confirmSourceExtractPopover,
  copyMcpFromSourceExtractPopover,
  openSourceCitation,
  returnFromSourceBreadcrumb,
  toggleSourceExtractConfirmPopover,
} from "../editor/sourceCitations.ts";
import { evaluateSourceExtractionStatus } from "../sidebar/fileTreeModel.ts";
import { useHudStore } from "./useHudStore.ts";

export interface DocHeaderPropertiesIslandProps {
  container?: HTMLElement | null;
}

export function DocHeaderPropertiesIsland({ container }: DocHeaderPropertiesIslandProps = {}) {
  const storeSnap = useHudStore((s) => s.snapshot);
  const hudLang = useHudStore((s) => s.lang);
  useStore(drawerStore, (s) => s.docHeaderRev);
  const docProps = useStore(drawerStore, (s) => s.docProperties);
  const extractPop = useStore(drawerStore, (s) => s.sourceExtractPopover);

  const snap = storeSnap ?? wb.SNAP;
  const lang = hudLang ?? wb.currentLang;
  const zh = lang === "zh";

  const targetEl =
    container ??
    (typeof document !== "undefined" ? document.getElementById("ks-doc-header") : null);
  const portalTarget =
    typeof document !== "undefined" ? (hudPortalContainer() ?? document.body) : null;

  const activePath = snap?.active_file_path || "";
  const docHumanTitle = snap ? formatDocHumanTitle(activePath) : "";
  const fullScopedPath = snap
    ? vaultPathLabel(activeProjectDisplayLabel(snap), activePath)
    : "cases/getting-started.md";
  const tabFilenameText = snap
    ? docHumanTitle
      ? `${docHumanTitle} · ${activePath}`
      : fullScopedPath
    : "cases/getting-started.md";

  const isSourceDoc = Boolean(snap && activePath.startsWith("sources/"));
  const isConfirmOpen = Boolean(
    extractPop.isOpen && extractPop.sourcePath && extractPop.sourcePath === activePath,
  );

  // Source manuscript bar calculations
  const sourceBanner = (() => {
    if (!snap || !isSourceDoc) return null;
    const activeSourceEntry = snap.vault_files.find((f) => f.rel_path === activePath);
    const activeSourceId =
      activeSourceEntry?.id ?? activePath.replace(/^sources\//, "").replace(/\.md$/, "");
    const status = evaluateSourceExtractionStatus(
      activePath,
      activeSourceId,
      snap.scene.nodes,
      snap.overview.recent_mutations,
    );
    const crumb = wb.sourceReturnBreadcrumb;
    const returnTargetLabel = crumb
      ? crumb.nodeId
        ? formatNodeHumanBadge(crumb.nodeId, 14)
        : formatDocHumanTitle(crumb.caseRelPath) || fileBaseName(crumb.caseRelPath)
      : "";
    return {
      status,
      bannerCopy: zh ? status.bannerText.zh : status.bannerText.en,
      crumb,
      returnTargetLabel,
    };
  })();

  // Structured provenance bar calculations
  const provenanceBanner = (() => {
    if (!snap || isSourceDoc) return null;
    const isCaseDoc = activePath.startsWith("cases/");
    const isWhatIfDoc = activePath.startsWith("what-if/");
    const activeCaseStem = activePath
      .replace(/^cases\//, "")
      .replace(/^principles\//, "")
      .replace(/^what-if\//, "")
      .replace(/\.md$/, "");
    const activeBranchId = snap.active_branch_id || "main";
    const activeSelIds =
      wb.selectedNodeIds.size > 0
        ? Array.from(wb.selectedNodeIds)
        : wb.focusedNodeId
          ? [cleanNodeIdOf(wb.focusedNodeId)]
          : [];
    const focusedNode = activeSelIds
      .map((id) => findSnapNode(id))
      .find((n) => n && n.tier !== "principle");

    const citationEntries: Array<{ nodeId: string; raw: string }> = [];
    for (const selId of activeSelIds) {
      const selNode = findSnapNode(selId);
      if (selNode && (selNode.sources?.length ?? 0) > 0) {
        for (const src of selNode.sources ?? []) {
          citationEntries.push({ nodeId: cleanNodeIdOf(selNode.node_id), raw: src });
        }
      }
    }
    if (citationEntries.length === 0) {
      for (const n of snap.scene.nodes) {
        if (n.branch_id === "main" && n.case_id === activeCaseStem && (n.sources?.length ?? 0) > 0) {
          for (const src of n.sources ?? []) {
            citationEntries.push({ nodeId: cleanNodeIdOf(n.node_id), raw: src });
          }
        }
      }
    }

    const readOnlyNewerFormat = Boolean(snap.read_only_newer_format);
    const canInspectStructured = (isCaseDoc || isWhatIfDoc) && !readOnlyNewerFormat;
    const targetCaseForCreate = isCaseDoc
      ? activeCaseStem
      : (snap.overview.what_if_details?.find((d) => d.branch_id === `what-if/${activeCaseStem}`)
          ?.case_id ?? "");

    return {
      isWhatIfDoc,
      activeCaseStem,
      activeBranchId,
      focusedNode,
      citations: citationEntries.slice(0, 4).map((entry) => ({
        ...entry,
        spec: parseSourceCitationSpec(entry.raw),
        nodeLabel: formatNodeHumanSummary(entry.nodeId, 12),
      })),
      readOnlyNewerFormat,
      canInspectStructured,
      targetCaseForCreate,
      roBadgeText: readOnlyNewerFormat
        ? t("doc.newerFormatBadge")
        : t("doc.structuredReadOnlyBadge"),
    };
  })();

  const hasPopSelection = Boolean(extractPop.rawExcerpt && extractPop.rawExcerpt.trim().length > 0);
  const popScopeLabel = hasPopSelection
    ? t("doc.extractScopeSelection").replace("{range}", extractPop.lineRange ?? "")
    : t("doc.extractScopeFull");
  const popExcerptPreview =
    hasPopSelection && extractPop.rawExcerpt
      ? extractPop.rawExcerpt.length > 96
        ? `${extractPop.rawExcerpt.slice(0, 96)}…`
        : extractPop.rawExcerpt
      : "";

  return (
    <>
      {targetEl
        ? createPortal(
            <>
              <div className="doc-path-line">
                <Icon name="fileText" />
                <span id="active-tab-filename" title={fullScopedPath}>
                  {tabFilenameText}
                </span>
              </div>
              <div className="doc-title-row">
                <h1 className="obs-doc-title" id="obs-doc-title">
                  {docProps.title}
                </h1>
              </div>
              <div className="obs-properties-grid" id="obs-properties-grid">
                {docProps.entries.map(([key, val]) => {
                  if (key === "tags" && Array.isArray(val)) {
                    return (
                      <div key={key} className="obs-prop-row">
                        <span className="obs-prop-key">
                          <Icon name="tag" />
                          <span>tags</span>
                        </span>
                        <div className="obs-prop-val">
                          {val.map((tagVal, i) => (
                            <span key={`${tagVal}-${i}`} className="obs-tag-pill">
                              {tagVal}
                            </span>
                          ))}
                        </div>
                      </div>
                    );
                  }
                  if (key === "status") {
                    const s = String(val);
                    return (
                      <div key={key} className="obs-prop-row">
                        <span className="obs-prop-key">
                          <Icon name="activity" />
                          <span>status</span>
                        </span>
                        <div className="obs-prop-val">
                          <span className={`obs-status-badge obs-status-${s}`}>
                            <i className="obs-status-dot" />
                            {s}
                          </span>
                        </div>
                      </div>
                    );
                  }
                  if (key === "summary") {
                    const text = String(val);
                    return (
                      <div key={key} className="obs-prop-row obs-prop-summary-row">
                        <span className="obs-prop-key">
                          <Icon name="alignLeft" />
                          <span>summary</span>
                        </span>
                        <div className="obs-prop-val obs-prop-summary" title={text}>
                          {text}
                        </div>
                      </div>
                    );
                  }
                  return (
                    <div key={key} className="obs-prop-row">
                      <span className="obs-prop-key">
                        <Icon name="hash" />
                        <span>{key}</span>
                      </span>
                      <div className="obs-prop-val obs-prop-mono">
                        {Array.isArray(val) ? val.join(", ") : val}
                      </div>
                    </div>
                  );
                })}
              </div>

              {sourceBanner ? (
                <div
                  className="source-manuscript-bar mode-source"
                  id="source-manuscript-bar"
                  data-extraction-state={sourceBanner.status.state}
                  style={{ display: "flex" }}
                >
                  <div className="smb-left">
                    {sourceBanner.crumb ? (
                      <button
                        type="button"
                        className="source-return-btn"
                        id="source-return-case-btn"
                        title={sourceBanner.crumb.caseRelPath}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          void returnFromSourceBreadcrumb();
                        }}
                      >
                        <Icon name="arrowLeft" />
                        <span>
                          {t("doc.returnToCase")} {sourceBanner.returnTargetLabel}
                        </span>
                      </button>
                    ) : null}
                    <span
                      className="smb-badge"
                      data-extraction-state={sourceBanner.status.state}
                    >
                      <span className="smb-ext-dot" aria-hidden="true" />
                      <Icon name="sourceNote" />
                      <span>{sourceBanner.bannerCopy}</span>
                    </span>
                  </div>
                  <div className="smb-right">
                    <button
                      type="button"
                      className={`ks-btn smb-extract-btn${isConfirmOpen ? " active" : ""}`}
                      id="extract-source-to-case-btn"
                      aria-haspopup="dialog"
                      aria-expanded={isConfirmOpen ? "true" : "false"}
                      data-confirm-active={isConfirmOpen ? "true" : "false"}
                      onMouseDown={(ev) => ev.preventDefault()}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        toggleSourceExtractConfirmPopover(ev.currentTarget);
                      }}
                    >
                      <Icon name="sparkles" />
                      <span>{t("doc.extractToCase")}</span>
                    </button>
                  </div>
                </div>
              ) : provenanceBanner ? (
                <div
                  className="source-manuscript-bar mode-provenance"
                  id="source-manuscript-bar"
                  data-structured-readonly="true"
                  data-newer-format={provenanceBanner.readOnlyNewerFormat ? "true" : "false"}
                  style={{ display: "flex" }}
                >
                  <div className="smb-left">
                    <span
                      className={`smb-badge${provenanceBanner.readOnlyNewerFormat ? " is-newer-format" : ""}`}
                      data-structured-readonly="true"
                    >
                      <span className="smb-ext-dot" aria-hidden="true" />
                      <Icon name="sourceNote" />
                      <span>{provenanceBanner.roBadgeText}</span>
                    </span>
                    {provenanceBanner.citations.length > 0 ? (
                      <div className="smb-chip-list">
                        {provenanceBanner.citations.map((c, idx) => (
                          <button
                            key={`${c.nodeId}:${c.raw}:${idx}`}
                            type="button"
                            className="smb-source-chip"
                            data-source-raw={c.raw}
                            data-source-node={c.nodeId}
                            title={`#${c.nodeId} · ${c.spec.relPath}`}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              void openSourceCitation(c.raw, c.nodeId);
                            }}
                          >
                            <Icon name="paperclip" />
                            <span className="smb-chip-node">{c.nodeLabel}</span>
                            <span className="smb-chip-label">{c.spec.label}</span>
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                  <div className="smb-right">
                    {provenanceBanner.canInspectStructured ? (
                      <button
                        type="button"
                        className="smb-link-chip"
                        id="doc-add-node-btn"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          hooks.openNodeInspector({
                            mode: "create",
                            caseId: provenanceBanner.targetCaseForCreate || undefined,
                            branchId: provenanceBanner.isWhatIfDoc
                              ? `what-if/${provenanceBanner.activeCaseStem}`
                              : provenanceBanner.activeBranchId,
                          });
                        }}
                      >
                        <Icon name="plus" />
                        <span>{t("inspector.addNodeBtn")}</span>
                      </button>
                    ) : null}
                    {provenanceBanner.canInspectStructured && provenanceBanner.focusedNode ? (
                      <button
                        type="button"
                        className="smb-link-chip"
                        id="doc-edit-node-btn"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          const fn = provenanceBanner.focusedNode;
                          if (!fn) return;
                          hooks.openNodeInspector({
                            mode: "edit",
                            nodeId: cleanNodeIdOf(fn.node_id),
                            caseId: fn.case_id,
                            branchId: fn.branch_id || provenanceBanner.activeBranchId,
                          });
                        }}
                      >
                        <Icon name="sliders" />
                        <span>
                          {t("inspector.editNodeBtn")} #{cleanNodeIdOf(provenanceBanner.focusedNode.node_id)}
                        </span>
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : (
                <div
                  className="source-manuscript-bar"
                  id="source-manuscript-bar"
                  style={{ display: "none" }}
                />
              )}
            </>,
            targetEl,
          )
        : null}

      {portalTarget && extractPop.isOpen && extractPop.sourcePath
        ? createPortal(
            <div
              className="source-extract-confirm-popover open"
              id="source-extract-confirm-popover"
              role="dialog"
              aria-modal="false"
              data-confirm-open="true"
              style={{ left: `${extractPop.leftPx}px`, top: `${extractPop.topPx}px` }}
            >
              <div className="source-extract-confirm-top">
                <div className="source-extract-confirm-head">
                  <span className="source-extract-confirm-dot" aria-hidden="true" />
                  <span className="source-extract-confirm-title">
                    {t("doc.extractConfirmTitle")}
                  </span>
                </div>
                <span
                  className="source-extract-confirm-badge"
                  data-extract-scope={hasPopSelection ? "selection" : "full"}
                >
                  {popScopeLabel}
                </span>
              </div>
              <div className="source-extract-confirm-meta">
                <code>{extractPop.sourcePath}</code>
              </div>
              {popExcerptPreview ? (
                <div className="source-extract-confirm-excerpt">“{popExcerptPreview}”</div>
              ) : null}
              <div className="source-extract-confirm-desc">{t("doc.extractConfirmDesc")}</div>
              <div className="source-extract-confirm-actions">
                <button
                  type="button"
                  className="source-extract-confirm-btn"
                  data-extract-popover-action="cancel"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    closeSourceExtractConfirmPopover("cancel");
                  }}
                >
                  {t("modal.cancelBtn")}
                </button>
                <button
                  type="button"
                  className="source-extract-confirm-btn"
                  data-extract-popover-action="copy-mcp-prompt"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    copyMcpFromSourceExtractPopover();
                  }}
                >
                  {t("doc.extractCopyMcpPrompt")}
                </button>
                <button
                  type="button"
                  className="source-extract-confirm-btn is-primary"
                  data-extract-popover-action="confirm"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    confirmSourceExtractPopover();
                  }}
                >
                  {t("doc.extractConfirmSubmit")}
                </button>
              </div>
            </div>,
            portalTarget,
          )
        : null}
    </>
  );
}
