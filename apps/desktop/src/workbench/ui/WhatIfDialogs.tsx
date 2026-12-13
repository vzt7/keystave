import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { Button } from "#components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "#components/ui/dialog";
import { Input } from "#components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "#components/ui/select";
import { Textarea } from "#components/ui/textarea";
import {
  deriveAsciiWhatIfSlug,
  filterAndOverlayCounterfactualScene,
  resolveCounterfactualStepRelation,
  resolveWhatIfFormPivot,
  type WhatIfStepRelationKind,
} from "../../diffAndWhatIf.ts";
import { listModeCompletionKinds } from "../../modeCatalog.ts";
import { revealOnCanvas } from "../canvasView/reveal.ts";
import { dialogStore } from "../core/dialogStore.ts";
import { showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { applyBottomDockOpenState, setActiveBottomDockTab } from "../dock/bottomDock.ts";
import { renderWhatIfBottomDock } from "../dock/whatIfDock.ts";
import {
  formatWhatIfFriendlyName,
  getResolvedWhatIfDetails,
  getWhatIfBranchVisualToken,
} from "../dock/whatIfModel.ts";
import { useHudStore } from "./useHudStore.ts";

function sanitizeWhatIfSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^what-if\//i, "")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const INITIAL_RELATION_MODES: Array<{
  value: "causes" | "falsifies" | "supersedes";
  labelKey: string;
  hintKey: string;
}> = [
  { value: "causes", labelKey: "whatif.relModeCauses", hintKey: "whatif.relModeCausesHint" },
  {
    value: "falsifies",
    labelKey: "whatif.relModeFalsifies",
    hintKey: "whatif.relModeFalsifiesHint",
  },
  {
    value: "supersedes",
    labelKey: "whatif.relModeSupersedes",
    hintKey: "whatif.relModeSupersedesHint",
  },
];

export function CreateWhatIfDialog() {
  const dialog = useStore(dialogStore, (s) => s.createWhatIf);
  const storeSnap = useHudStore((s) => s.snapshot);
  const lang = useHudStore((s) => s.lang);
  const snap = storeSnap ?? wb.SNAP;

  const existingBranchIds = useMemo(() => snap?.overview?.branches ?? [], [snap]);

  const mainNodes = useMemo(
    () => (snap?.scene?.nodes ?? []).filter((n) => n.branch_id === "main"),
    [snap],
  );

  const pivotOptions = useMemo(() => {
    const caseTitleById = new Map<string, string>();
    for (const f of snap?.vault_files ?? []) {
      if (f.kind === "case") {
        caseTitleById.set(f.id, f.title || f.rel_path);
      }
    }
    const distinctCaseIds = new Set(mainNodes.map((n) => n.case_id).filter(Boolean));
    const showDocPrefix = distinctCaseIds.size > 1;
    return mainNodes.map((n) => {
      const cid = n.node_id.replace(/^#/, "");
      const docTitle = caseTitleById.get(n.case_id) ?? n.case_id;
      const shortText = n.content.length > 40 ? `${n.content.slice(0, 40)}…` : n.content;
      return {
        value: `#${cid}`,
        caseId: n.case_id,
        docTitle,
        label: showDocPrefix ? `[${docTitle}] ${shortText} (#${cid})` : `${shortText} (#${cid})`,
      };
    });
  }, [mainNodes, snap]);

  const [pivotNodeId, setPivotNodeId] = useState("");
  const [pivotSearch, setPivotSearch] = useState("");
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("scenario-1");
  const [slugTouched, setSlugTouched] = useState(false);
  const [initialRelation, setInitialRelation] = useState<"causes" | "falsifies" | "supersedes">(
    "causes",
  );
  const [hypothesis, setHypothesis] = useState("");
  const [decision, setDecision] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!dialog.open) return;
    const activeSnap = storeSnap ?? wb.SNAP;
    const activeMain = (activeSnap?.scene?.nodes ?? []).filter((n) => n.branch_id === "main");
    const targetCleanPivot = resolveWhatIfFormPivot(
      dialog.defaultPivotNodeId || undefined,
      wb.focusedNodeId,
      activeMain.map((n) => n.node_id),
    );
    const autoSlug = deriveAsciiWhatIfSlug(
      "",
      activeSnap?.overview?.branches ?? [],
      targetCleanPivot ? `plan-${targetCleanPivot}` : "scenario",
    );

    setPivotNodeId(targetCleanPivot ? `#${targetCleanPivot}` : "");
    setPivotSearch("");
    setTitle("");
    setSlug(autoSlug);
    setSlugTouched(false);
    setInitialRelation("causes");
    setHypothesis("");
    setDecision("");
    setSubmitting(false);

    const raf = requestAnimationFrame(() => {
      titleRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [dialog.open, dialog.seq]);

  const filteredPivotOptions = useMemo(() => {
    const q = pivotSearch.trim().toLowerCase();
    if (!q) return pivotOptions;
    return pivotOptions.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        opt.value.toLowerCase().includes(q) ||
        opt.docTitle.toLowerCase().includes(q),
    );
  }, [pivotOptions, pivotSearch]);

  const selectedPivotOpt = pivotOptions.find((opt) => opt.value === pivotNodeId);
  const selectedPivotLabel = selectedPivotOpt?.label ?? t("whatif.pivotPlaceholder");
  const fallbackAutoSlug = useMemo(
    () =>
      deriveAsciiWhatIfSlug(
        title.trim() || hypothesis.trim(),
        existingBranchIds,
        "scenario",
      ),
    [title, hypothesis, existingBranchIds],
  );
  const resolvedPreviewSlug = sanitizeWhatIfSlug(slug) || fallbackAutoSlug;
  const previewBranch = `what-if/${resolvedPreviewSlug}`;

  const handleClose = () => {
    if (submitting) return;
    dialogStore.getState().closeCreateWhatIf();
  };

  const handleSubmit = async (ev: React.FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    if (submitting) return;
    const trimmedPivot = pivotNodeId.trim();
    if (!trimmedPivot && pivotOptions.length > 0) {
      showToast(t("whatif.pivotRequired"), "WHAT-IF");
      return;
    }

    const cleanSlug =
      sanitizeWhatIfSlug(slug) ||
      deriveAsciiWhatIfSlug(title.trim() || hypothesis.trim(), existingBranchIds, "scenario");

    const resolvedHypothesis =
      hypothesis.trim() ||
      (lang === "zh"
        ? trimmedPivot
          ? `围绕 [${trimmedPivot}] 的平行推演假设`
          : "平行推演假设"
        : trimmedPivot
          ? `What-If hypothesis anchored on [${trimmedPivot}]`
          : "What-If hypothesis");
    const resolvedTitle = title.trim() || resolvedHypothesis.slice(0, 48);
    const trimmedDecision = decision.trim();
    const fallbackBranchId = `what-if/${cleanSlug}`;
    const submitPivotOpt = pivotOptions.find((opt) => opt.value === trimmedPivot);

    setSubmitting(true);
    try {
      dialogStore.getState().closeCreateWhatIf();
      wb.showAllWhatIfBranches = false;
      const nextSnap = await callIpc("create_what_if_branch", {
        branch_slug: cleanSlug,
        ...(submitPivotOpt?.caseId ? { case_id: submitPivotOpt.caseId } : {}),
        ...(trimmedPivot ? { pivot_node_id: trimmedPivot } : {}),
        title: resolvedTitle,
        hypothesis: resolvedHypothesis,
        ...(trimmedDecision ? { decision_content: trimmedDecision } : {}),
        initial_relation: initialRelation,
      });
      const createdBranchId =
        nextSnap?.active_branch_id && nextSnap.active_branch_id !== "main"
          ? nextSnap.active_branch_id
          : fallbackBranchId;
      setActiveBottomDockTab("what-if");
      applyBottomDockOpenState("click_inside");
      renderWhatIfBottomDock(true);
      revealOnCanvas({
        kind: "whatIf",
        focus: {
          kind: "branch",
          branchId: createdBranchId,
          pivotNodeId: trimmedPivot,
        },
      });
      showToast(`${t("whatif.createdToast")}: ${resolvedTitle}`, "WHAT-IF");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={dialog.open}
      onOpenChange={(open) => {
        if (!open) handleClose();
      }}
    >
      <DialogContent
        id="create-whatif-modal"
        data-whatif-dialog="true"
        className="sm:max-w-lg"
      >
        <form
          id="create-whatif-form"
          className="flex flex-col gap-3.5"
          onSubmit={(ev) => {
            void handleSubmit(ev);
          }}
        >
          <DialogHeader>
            <DialogTitle>{t("whatif.modalTitle")}</DialogTitle>
            <DialogDescription>{t("whatif.modalSubtitle")}</DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
            <span>{t("whatif.pivotLabel")}</span>
            {pivotOptions.length > 0 ? (
              <Input
                id="whatif-pivot-search"
                type="text"
                value={pivotSearch}
                onChange={(ev) => setPivotSearch(ev.target.value)}
                placeholder={t("whatif.pivotSearchPlaceholder")}
                className="h-7 text-xs"
              />
            ) : null}
            <Select
              value={pivotNodeId}
              onValueChange={(next) => setPivotNodeId(typeof next === "string" ? next : "")}
            >
              <SelectTrigger id="whatif-pivot-select" aria-label={t("whatif.pivotLabel")}>
                <SelectValue>{() => selectedPivotLabel}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {pivotOptions.length > 0 ? (
                  <SelectItem value="">{t("whatif.pivotPlaceholder")}</SelectItem>
                ) : null}
                {filteredPivotOptions.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
            <span>{t("whatif.titleLabel")}</span>
            <Input
              ref={titleRef}
              id="whatif-title-input"
              type="text"
              value={title}
              onChange={(ev) => {
                const nextTitle = ev.target.value;
                setTitle(nextTitle);
                if (!slugTouched) {
                  setSlug(
                    deriveAsciiWhatIfSlug(
                      nextTitle.trim() || hypothesis.trim(),
                      existingBranchIds,
                      "scenario",
                    ),
                  );
                }
              }}
              placeholder={t("whatif.titlePlaceholder")}
            />
          </label>

          <div className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
            <span>{t("whatif.relationModeLabel")}</span>
            <div id="whatif-relation-mode" className="grid grid-cols-3 gap-1.5">
              {INITIAL_RELATION_MODES.map((mode) => {
                const active = initialRelation === mode.value;
                return (
                  <button
                    key={mode.value}
                    type="button"
                    data-whatif-rel-mode={mode.value}
                    aria-pressed={active}
                    onClick={() => setInitialRelation(mode.value)}
                    className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                      active
                        ? "border-ring bg-muted text-foreground"
                        : "border-border bg-muted/30 text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {t(mode.labelKey)}
                  </button>
                );
              })}
            </div>
            <span className="font-mono text-[11px] font-normal text-muted-foreground">
              {t(
                INITIAL_RELATION_MODES.find((m) => m.value === initialRelation)?.hintKey ??
                  "whatif.relModeCausesHint",
              )}
            </span>
          </div>

          <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
            <span>{t("whatif.hypothesisLabel")}</span>
            <Input
              id="whatif-hypothesis-input"
              type="text"
              value={hypothesis}
              onChange={(ev) => {
                const nextHyp = ev.target.value;
                setHypothesis(nextHyp);
                if (!slugTouched && !title.trim()) {
                  setSlug(deriveAsciiWhatIfSlug(nextHyp, existingBranchIds, "scenario"));
                }
              }}
              placeholder={t("whatif.hypothesisPlaceholder")}
              required
            />
          </label>

          <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
            <span>{t("whatif.decisionLabel")}</span>
            <Textarea
              id="whatif-decision-input"
              rows={2}
              value={decision}
              onChange={(ev) => setDecision(ev.target.value)}
              placeholder={t("whatif.decisionPlaceholder")}
            />
          </label>

          <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
            <span className="flex items-center justify-between gap-2">
              <span>{t("whatif.slugLabel")}</span>
              <span
                id="whatif-branch-preview"
                className="max-w-[65%] truncate rounded-md border border-border bg-muted px-1.5 py-0.5 font-mono text-[11px] font-normal text-muted-foreground"
              >
                {previewBranch}
              </span>
            </span>
            <div className="flex h-7 w-full items-center overflow-hidden rounded-md border border-border bg-input/70 focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/50">
              <span className="shrink-0 border-r border-border bg-muted/60 px-2 font-mono text-[11px] text-muted-foreground">
                what-if/
              </span>
              <input
                id="whatif-slug-input"
                type="text"
                className="h-full min-w-0 flex-1 bg-transparent px-2 font-mono text-[11px] text-foreground outline-none placeholder:text-muted-foreground"
                placeholder="scenario-1"
                value={slug}
                onChange={(ev) => {
                  setSlugTouched(true);
                  setSlug(ev.target.value);
                }}
              />
            </div>
          </label>

          <DialogFooter>
            <Button
              id="cancel-whatif-modal-btn"
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={handleClose}
            >
              <span>{t("modal.cancelBtn")}</span>
            </Button>
            <Button id="submit-whatif-modal-btn" type="submit" disabled={submitting}>
              <span>{t("whatif.submitBtn")}</span>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const RELATION_OPTIONS: Array<{ value: WhatIfStepRelationKind; labelKey: string }> = [
  { value: "causes", labelKey: "whatif.relCauses" },
  { value: "supports", labelKey: "whatif.relSupports" },
  { value: "depends_on", labelKey: "whatif.relDependsOn" },
  { value: "falsifies", labelKey: "whatif.relFalsifies" },
  { value: "supersedes", labelKey: "whatif.relSupersedes" },
];

export function WhatIfStepDialog() {
  const dialog = useStore(dialogStore, (s) => s.whatIfStep);
  const storeSnap = useHudStore((s) => s.snapshot);
  const lang = useHudStore((s) => s.lang);
  const snap = storeSnap ?? wb.SNAP;

  const branchId = dialog.branchId;
  const cleanEditId = dialog.editNodeId.trim().replace(/^#/, "");

  const contextData = useMemo(() => {
    if (!dialog.open || !snap || !branchId) {
      return {
        detail: undefined,
        token: getWhatIfBranchVisualToken(branchId),
        friendlyName: formatWhatIfFriendlyName(branchId),
        editingNode: undefined,
        existingRel: null,
        targetOptions: [] as Array<{ value: string; label: string }>,
        preferredTarget: "",
      };
    }
    const details = getResolvedWhatIfDetails();
    const detail = details.find((d) => d.branch_id === branchId);
    const token = getWhatIfBranchVisualToken(branchId);
    const friendlyName = formatWhatIfFriendlyName(branchId, detail?.title);

    const filtered = filterAndOverlayCounterfactualScene(
      snap.scene.nodes,
      snap.scene.edges,
      branchId,
      false,
    );
    const branchSteps = filtered.renderableNodes.filter((n) => n.branch_id === branchId);
    const caseMainNodes = filtered.renderableNodes.filter(
      (n) => n.branch_id === "main" && (!detail?.case_id || n.case_id === detail.case_id),
    );
    const mainCandidates =
      caseMainNodes.length > 0
        ? caseMainNodes
        : filtered.renderableNodes.filter((n) => n.branch_id === "main");

    const editingNode = cleanEditId
      ? branchSteps.find((n) => n.node_id.replace(/^#/, "") === cleanEditId)
      : undefined;
    const existingRel = editingNode
      ? resolveCounterfactualStepRelation(cleanEditId, branchId, snap.scene.edges)
      : null;
    const latestBranchStep = branchSteps[branchSteps.length - 1];
    const preferredTarget = (
      dialog.defaultTargetNodeId ||
      existingRel?.targetNodeId ||
      (wb.focusedNodeId && wb.focusedNodeId !== cleanEditId ? wb.focusedNodeId : "") ||
      latestBranchStep?.node_id ||
      detail?.pivot_node_id ||
      mainCandidates[0]?.node_id ||
      ""
    ).replace(/^#/, "");

    const stepPrefix = lang === "zh" ? "[沙盒]" : "[What-If]";
    const mainPrefix = lang === "zh" ? "[主线]" : "[Main]";
    const stepOpts = branchSteps
      .filter((n) => n.node_id.replace(/^#/, "") !== cleanEditId)
      .map((n) => {
        const cid = n.node_id.replace(/^#/, "");
        const shortText = n.content.length > 40 ? `${n.content.slice(0, 40)}…` : n.content;
        return { value: `#${cid}`, label: `${stepPrefix} ${shortText} (#${cid})` };
      });
    const mainOpts = mainCandidates.map((n) => {
      const cid = n.node_id.replace(/^#/, "");
      const shortText = n.content.length > 40 ? `${n.content.slice(0, 40)}…` : n.content;
      return { value: `#${cid}`, label: `${mainPrefix} ${shortText} (#${cid})` };
    });

    return {
      detail,
      token,
      friendlyName,
      editingNode,
      existingRel,
      targetOptions: [...stepOpts, ...mainOpts],
      preferredTarget,
    };
  }, [dialog.open, dialog.seq, snap, branchId, cleanEditId, dialog.defaultTargetNodeId, lang]);

  const activeModeId =
    snap?.projects?.find((p) => p.project_id === snap.active_project_id)?.mode ?? "decision_os";
  const stepTypeOptions = useMemo(() => {
    const kinds = listModeCompletionKinds(snap?.active_mode_schema ?? activeModeId);
    const base = kinds.map((item) => ({
      value: item.tag,
      label: `${lang === "zh" ? item.zhLabel : item.enLabel} [${item.tag}]`,
    }));
    const editKind = contextData.editingNode?.kind?.trim();
    if (editKind && !base.some((o) => o.value === editKind)) {
      return [{ value: editKind, label: editKind }, ...base];
    }
    return base;
  }, [snap?.active_mode_schema, activeModeId, lang, contextData.editingNode?.kind]);

  const [targetNodeId, setTargetNodeId] = useState("");
  const [relation, setRelation] = useState<WhatIfStepRelationKind>("causes");
  const [nodeKind, setNodeKind] = useState("outcome");
  const [content, setContent] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const contentRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!dialog.open) return;
    const { editingNode, existingRel, preferredTarget } = contextData;
    setTargetNodeId(preferredTarget ? `#${preferredTarget}` : "");
    setRelation(dialog.defaultRelation ?? existingRel?.relation ?? "causes");
    const defaultKind = stepTypeOptions.some((o) => o.value === "outcome")
      ? "outcome"
      : stepTypeOptions[0]?.value ?? "outcome";
    setNodeKind(editingNode?.kind ?? defaultKind);
    setContent(editingNode ? editingNode.content : "");
    setSubmitting(false);

    const raf = requestAnimationFrame(() => {
      contentRef.current?.focus();
      if (editingNode) {
        contentRef.current?.select();
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [dialog.open, dialog.seq]);

  const isEditing = Boolean(contextData.editingNode);
  const selectedTargetLabel =
    contextData.targetOptions.find((o) => o.value === targetNodeId)?.label ?? targetNodeId;
  const selectedRelationLabel = t(
    RELATION_OPTIONS.find((o) => o.value === relation)?.labelKey ?? "whatif.relCauses",
  );
  const selectedTypeLabel =
    stepTypeOptions.find((o) => o.value === nodeKind)?.label ??
    nodeKind ??
    t("whatif.typeOutcome");

  const handleClose = () => {
    if (submitting) return;
    dialogStore.getState().closeWhatIfStep();
  };

  const handleSubmit = async (ev: React.FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    if (submitting) return;
    const resolvedBranch = (
      branchId.trim() ||
      (snap?.active_branch_id !== "main" ? snap?.active_branch_id : "") ||
      ""
    ).trim();
    if (!resolvedBranch || resolvedBranch === "main") {
      dialogStore.getState().closeWhatIfStep();
      return;
    }

    const resolvedTarget = targetNodeId.trim() || contextData.detail?.pivot_node_id || "";
    const resolvedContent =
      content.trim() ||
      (resolvedTarget
        ? lang === "zh"
          ? `基于 ${resolvedTarget} 的后续推演节点`
          : `Follow-up simulation step from ${resolvedTarget}`
        : t("whatif.stepFallback"));

    setSubmitting(true);
    try {
      dialogStore.getState().closeWhatIfStep();
      await callIpc("upsert_what_if_node", {
        branch_id: resolvedBranch,
        case_id: contextData.detail?.case_id || undefined,
        node_id: isEditing ? cleanEditId : undefined,
        kind: nodeKind || "outcome",
        content: resolvedContent,
        target_node_id: resolvedTarget,
        relation,
      });
      renderWhatIfBottomDock(true);
      revealOnCanvas({
        kind: "whatIf",
        focus: {
          kind: "branch",
          branchId: resolvedBranch,
          pivotNodeId: resolvedTarget,
        },
      });
      showToast(
        isEditing ? t("whatif.stepUpdatedToast") : t("whatif.stepAddedToast"),
        "WHAT-IF",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={dialog.open}
      onOpenChange={(open) => {
        if (!open) handleClose();
      }}
    >
      <DialogContent
        id="whatif-step-modal"
        data-whatif-step-dialog="true"
        className="sm:max-w-lg"
      >
        <form
          id="whatif-step-form"
          className="flex flex-col gap-4"
          onSubmit={(ev) => {
            void handleSubmit(ev);
          }}
        >
          <DialogHeader>
            <DialogTitle id="whatif-step-modal-title">
              {isEditing ? t("whatif.stepModalEditTitle") : t("whatif.stepModalTitle")}
            </DialogTitle>
            <DialogDescription id="whatif-step-modal-subtitle">
              {t("whatif.stepModalSubtitle")}
            </DialogDescription>
          </DialogHeader>

          <div
            id="whatif-step-branch-pill"
            className="inline-flex w-fit items-center gap-2 rounded-md border border-border bg-muted/60 px-2.5 py-1 text-xs text-foreground"
          >
            <span
              className="size-[5px] shrink-0 rounded-full"
              style={{ backgroundColor: contextData.token.accentHex }}
            />
            <span>{contextData.friendlyName}</span>
            <span className="font-mono text-muted-foreground">({branchId})</span>
          </div>

          <div className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
            <span>{t("whatif.stepTargetLabel")}</span>
            <Select
              value={targetNodeId}
              onValueChange={(next) => setTargetNodeId(typeof next === "string" ? next : "")}
            >
              <SelectTrigger id="whatif-step-target-select" aria-label={t("whatif.stepTargetLabel")}>
                <SelectValue>{() => selectedTargetLabel}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {contextData.targetOptions.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
            <span>{t("whatif.stepRelationLabel")}</span>
            <Select
              value={relation}
              onValueChange={(next) =>
                setRelation((typeof next === "string" ? next : "causes") as WhatIfStepRelationKind)
              }
            >
              <SelectTrigger
                id="whatif-step-relation-select"
                aria-label={t("whatif.stepRelationLabel")}
              >
                <SelectValue>{() => selectedRelationLabel}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {RELATION_OPTIONS.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {t(opt.labelKey)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
            <span>{t("whatif.stepTypeLabel")}</span>
            <Select
              value={nodeKind}
              onValueChange={(next) => setNodeKind(typeof next === "string" ? next : "outcome")}
            >
              <SelectTrigger id="whatif-step-type-select" aria-label={t("whatif.stepTypeLabel")}>
                <SelectValue>{() => selectedTypeLabel}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {stepTypeOptions.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
            <span>{t("whatif.stepContentLabel")}</span>
            <Textarea
              ref={contentRef}
              id="whatif-step-content-input"
              rows={3}
              value={content}
              onChange={(ev) => setContent(ev.target.value)}
              placeholder={t("whatif.stepContentPlaceholder")}
              required
            />
          </label>

          <DialogFooter>
            <Button
              id="cancel-whatif-step-btn"
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={handleClose}
            >
              <span>{t("modal.cancelBtn")}</span>
            </Button>
            <Button id="submit-whatif-step-btn" type="submit" disabled={submitting}>
              <span id="submit-whatif-step-label">
                {isEditing ? t("whatif.stepSaveEditBtn") : t("whatif.stepSubmitBtn")}
              </span>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
