import { memo, useEffect, useMemo, useRef, useState } from "react";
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
  computeWhatIfBranchImpactSummary,
  deriveAsciiWhatIfSlug,
  filterAndOverlayCounterfactualScene,
  resolveCounterfactualStepRelation,
  resolveWhatIfFormPivot,
  type WhatIfStepRelationKind,
} from "../../diffAndWhatIf.ts";
import { listModeCompletionKinds } from "../../modeCatalog.ts";
import { collectNodeCardEntities } from "../canvas/detailCard/detailCardModel.ts";
import { revealOnCanvas } from "../canvasView/reveal.ts";
import { dialogStore } from "../core/dialogStore.ts";
import { showToast } from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { callIpcResult } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { callWriteWithReceipt } from "../core/writeReceipts.ts";
import { applyBottomDockOpenState, setActiveBottomDockTab } from "../dock/bottomDock.ts";
import { applyWhatIfBranchAction, renderWhatIfBottomDock } from "../dock/whatIfDock.ts";
import {
  formatWhatIfFriendlyName,
  getResolvedWhatIfDetails,
  getWhatIfBranchVisualToken,
} from "../dock/whatIfModel.ts";
import { useDraftDismiss } from "./useDraftDismiss.ts";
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
  const storeSnap = useHudStore((s) => dialog.open ? s.snapshot : null);
  const lang = useHudStore((s) => s.lang);
  const snap = storeSnap ?? wb.SNAP;

  const existingBranchIds = useMemo(() => snap?.overview?.branches ?? [], [snap?.overview?.branches]);

  const [pivotNodeId, setPivotNodeId] = useState("");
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

  const { initialDraft, handleClose } = useDraftDismiss("createWhatIf", {
    pivotNodeId, title, slug, initialRelation, hypothesis, decision,
  }, submitting, dialogStore.getState().closeCreateWhatIf);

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

    const pivot = targetCleanPivot ? `#${targetCleanPivot}` : "";
    initialDraft.current = {
      pivotNodeId: pivot, title: "", slug: autoSlug, initialRelation: "causes", hypothesis: "", decision: "",
    };
    const draft = initialDraft.current;
    setPivotNodeId(draft.pivotNodeId);
    setTitle(draft.title);
    setSlug(draft.slug);
    setSlugTouched(false);
    setInitialRelation(draft.initialRelation);
    setHypothesis(draft.hypothesis);
    setDecision(draft.decision);
    setSubmitting(false);

    const raf = requestAnimationFrame(() => {
      titleRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [dialog.open, dialog.seq]);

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

  const handleSubmit = async (ev: React.FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    if (submitting) return;
    const trimmedPivot = pivotNodeId.trim();
    const nodes = (storeSnap ?? wb.SNAP)?.scene.nodes ?? [];
    if (!trimmedPivot && nodes.some((n) => n.branch_id === "main")) {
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
    const pivot = nodes.find(
      (n) => n.branch_id === "main" && "#" + n.node_id.replace(/^#/, "") === trimmedPivot,
    );

    setSubmitting(true);
    try {
      const receipt = await callWriteWithReceipt("create_what_if_branch", {
        branch_slug: cleanSlug,
        ...(pivot?.case_id ? { case_id: pivot.case_id } : {}),
        ...(trimmedPivot ? { pivot_node_id: trimmedPivot } : {}),
        title: resolvedTitle,
        hypothesis: resolvedHypothesis,
        ...(trimmedDecision ? { decision_content: trimmedDecision } : {}),
        initial_relation: initialRelation,
      }, dialog.scope);
      if (dialogStore.getState().createWhatIf.seq !== dialog.seq) return;
      const createdBranchId = receipt.branch_id;
      dialogStore.getState().closeCreateWhatIf();
      if (wb.SNAP?.active_branch_id !== createdBranchId) return;
      wb.showAllWhatIfBranches = false;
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
    } catch (error) {
      showToast(String(error), "ERROR");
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
        className="min-w-0 max-h-[calc(100dvh-2rem)] overflow-x-hidden overflow-y-auto sm:max-w-lg"
      >
        <form
          id="create-whatif-form"
          className="flex min-w-0 w-full flex-col gap-3.5"
          onSubmit={(ev) => {
            void handleSubmit(ev);
          }}
        >
          <DialogHeader>
            <DialogTitle>{t("whatif.modalTitle")}</DialogTitle>
            <DialogDescription>{t("whatif.modalSubtitle")}</DialogDescription>
          </DialogHeader>

          <WhatIfPivotPicker
            key={dialog.seq}
            pivotNodeId={pivotNodeId}
            setPivotNodeId={setPivotNodeId}
          />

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

// Base UI keeps the picker mounted through the exit animation. File-only
// updates reuse the scene and catalog, while actual changes refresh the list.
const WhatIfPivotPicker = memo(function WhatIfPivotPicker({
  pivotNodeId, setPivotNodeId,
}: {
  pivotNodeId: string;
  setPivotNodeId: (value: string) => void;
}) {
  const nodes = useHudStore((s) => s.snapshot?.scene?.nodes) ?? wb.SNAP?.scene?.nodes;
  const files = useHudStore((s) => s.snapshot?.vault_files) ?? wb.SNAP?.vault_files;
  useHudStore((s) => s.lang);
  const [pivotSearch, setPivotSearch] = useState("");
  const mainNodes = useMemo(
    () => (nodes ?? []).filter((n) => n.branch_id === "main"),
    [nodes],
  );

  const pivotOptions = useMemo(() => {
    const caseTitleById = new Map<string, string>();
    for (const f of files ?? []) {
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
        docTitle,
        label: showDocPrefix ? `[${docTitle}] ${shortText} (#${cid})` : `${shortText} (#${cid})`,
      };
    });
  }, [mainNodes, files]);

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

  return (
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
          <PivotItems options={filteredPivotOptions} />
        </SelectContent>
      </Select>
    </div>
  );
});

const PivotItems = memo(function PivotItems({
  options,
}: { options: Array<{ value: string; label: string }> }) {
  return options.map((opt) => (
    <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
  ));
});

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
    // A reference to a local step always resolves inside the branch. Offering
    // a second mainline option for that ID would silently target the step.
    const stepIds = new Set(
      (snap.scene.what_if_steps?.[branchId] ?? branchSteps).map((n) => n.node_id.replace(/^#/, "")),
    );
    const mainNodes = filtered.renderableNodes.filter(
      (n) => n.branch_id === "main" && !stepIds.has(n.node_id.replace(/^#/, "")),
    );
    const caseMainNodes = mainNodes.filter((n) => !detail?.case_id || n.case_id === detail.case_id);
    const mainCandidates = caseMainNodes.length > 0 ? caseMainNodes : mainNodes;

    const editingNode = cleanEditId
      ? branchSteps.find((n) => n.node_id.replace(/^#/, "") === cleanEditId)
      : undefined;
    const existingRel = editingNode
      ? resolveCounterfactualStepRelation(cleanEditId, branchId, snap.scene.edges)
      : null;
    const latestBranchStep = branchSteps[branchSteps.length - 1];
    const newTarget = wb.focusedNodeId || latestBranchStep?.node_id ||
      detail?.pivot_node_id || mainCandidates[0]?.node_id || "";
    const preferredTarget = (
      dialog.defaultTargetNodeId || (cleanEditId ? existingRel?.targetNodeId ?? "" : newTarget)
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
  const [eventDate, setEventDate] = useState("");
  const [entitiesText, setEntitiesText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const contentRef = useRef<HTMLTextAreaElement>(null);
  // Compare with the draft at open time, even if a newer scene arrives during editing.
  const initial = useRef<{
    content?: string;
    kind?: string;
    date: string;
    entities: string;
    edge: ReturnType<typeof resolveCounterfactualStepRelation> | null;
  } | null>(null);

  const { initialDraft, handleClose } = useDraftDismiss("whatIfStep", {
    targetNodeId, relation, nodeKind, content, eventDate, entitiesText,
  }, submitting, dialogStore.getState().closeWhatIfStep);

  useEffect(() => {
    if (!dialog.open) return;
    const { editingNode, existingRel, preferredTarget } = contextData;
    const defaultKind = stepTypeOptions.some((o) => o.value === "outcome")
      ? "outcome"
      : stepTypeOptions[0]?.value ?? "outcome";
    const date = editingNode?.event_time?.slice(0, 10) ?? "";
    const entities = editingNode
      ? (editingNode.entities ?? collectNodeCardEntities(snap?.scene?.entity_ribbons, cleanEditId))
        .map((name) => /[\s,，、]/.test(name) ? `@[${name}]` : name).join(", ")
      : "";
    initial.current = { date, entities, edge: existingRel, content: editingNode?.content, kind: editingNode?.kind };
    initialDraft.current = {
      targetNodeId: preferredTarget ? `#${preferredTarget}` : "",
      relation: dialog.defaultRelation ?? existingRel?.relation ?? "causes",
      nodeKind: editingNode?.kind ?? defaultKind,
      content: editingNode?.content ?? "",
      eventDate: date,
      entitiesText: entities,
    };
    const draft = initialDraft.current;
    setTargetNodeId(draft.targetNodeId);
    setRelation(draft.relation);
    setNodeKind(draft.nodeKind);
    setContent(draft.content);
    setEventDate(draft.eventDate);
    setEntitiesText(draft.entitiesText);
    setSubmitting(false);

    const raf = requestAnimationFrame(() => {
      contentRef.current?.focus();
      if (editingNode) {
        contentRef.current?.select();
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [dialog.open, dialog.seq]);

  const isEditing = Boolean(cleanEditId);
  const selectedTargetLabel =
    contextData.targetOptions.find((o) => o.value === targetNodeId)?.label ?? targetNodeId;
  const selectedRelationLabel = t(
    RELATION_OPTIONS.find((o) => o.value === relation)?.labelKey ?? "whatif.relCauses",
  );
  const selectedTypeLabel =
    stepTypeOptions.find((o) => o.value === nodeKind)?.label ??
    nodeKind ??
    t("whatif.typeOutcome");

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

    if (isEditing && (initial.current?.content === undefined || !contextData.editingNode || !content.trim())) {
      showToast(lang === "zh" ? "请重新打开已有步骤并填写正文。" : "Reopen an existing step and enter its text.", "ERROR");
      return;
    }
    if (/[\r\n]/.test(content.trim())) {
      showToast(t("inspector.singleLine"), "ERROR");
      return;
    }
    const resolvedTarget = targetNodeId.trim() || (isEditing ? "" : contextData.detail?.pivot_node_id ?? "");
    const previous = initial.current;
    const oldEdge = previous?.edge;
    const edgeChanged = resolvedTarget.replace(/^#/, "") !== oldEdge?.targetNodeId ||
      relation !== oldEdge?.relation;
    const resolvedContent =
      content.trim() ||
      (resolvedTarget
        ? lang === "zh"
          ? `基于 ${resolvedTarget} 的后续推演节点`
          : `Follow-up simulation step from ${resolvedTarget}`
        : t("whatif.stepFallback"));

    const trimmedDate = eventDate.trim();
    const entityTokens = entitiesText.matchAll(/@?\[([^\]]+)\]|[^\s,，、]+/gu);
    const parsedEntities = Array.from(new Set(
      Array.from(entityTokens, (m) => (m[1] ?? m[0].replace(/^@+/, "")).trim()).filter(Boolean),
    ));

    setSubmitting(true);
    try {
      const { error, result } = await callIpcResult("upsert_what_if_node", {
        branch_id: resolvedBranch,
        case_id: contextData.detail?.case_id || undefined,
        ...(isEditing ? {
          node_id: cleanEditId, require_existing: true,
          expected_content: previous?.content, expected_kind: previous?.kind,
        } : {}),
        kind: nodeKind || "outcome",
        content: resolvedContent,
        ...(edgeChanged && resolvedTarget ? { target_node_id: resolvedTarget, relation } : {}),
        ...(edgeChanged && oldEdge?.targetNodeId ? {
          previous_target_node_id: oldEdge.targetNodeId,
          previous_relation: oldEdge.relation,
        } : {}),
        ...(trimmedDate !== previous?.date ? { event_time: trimmedDate } : {}),
        ...(entitiesText !== previous?.entities ? { entities: parsedEntities } : {}),
      }, dialog.scope);
      if (dialogStore.getState().whatIfStep.seq !== dialog.seq) return;
      if (error || !result?.node_id) {
        showToast(error || t("agent.writeUnconfirmed"), "ERROR");
        return;
      }
      dialogStore.getState().closeWhatIfStep();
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
    } catch (err) {
      showToast(String(err), "ERROR");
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

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
              <span>{t("whatif.stepDateLabel")}</span>
              <Input
                id="whatif-step-date-input"
                type="text"
                value={eventDate}
                onChange={(ev) => setEventDate(ev.target.value)}
                placeholder="2027-01-15"
              />
            </label>
            <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
              <span>{t("whatif.stepEntitiesLabel")}</span>
              <Input
                id="whatif-step-entities-input"
                type="text"
                value={entitiesText}
                onChange={(ev) => setEntitiesText(ev.target.value)}
                placeholder={t("whatif.stepEntitiesPlaceholder")}
              />
            </label>
          </div>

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

export function EditWhatIfMetaDialog() {
  const dialog = useStore(dialogStore, (s) => s.editWhatIfMeta);
  const storeSnap = useHudStore((s) => s.snapshot);
  useHudStore((s) => s.lang);
  const snap = storeSnap ?? wb.SNAP;
  const branchId = dialog.branchId;

  const detail = useMemo(
    () => (snap ? getResolvedWhatIfDetails().find((d) => d.branch_id === branchId) : undefined),
    [snap, branchId, dialog.seq],
  );
  const token = getWhatIfBranchVisualToken(branchId);

  const [title, setTitle] = useState("");
  const [hypothesis, setHypothesis] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);

  const { initialDraft, handleClose } = useDraftDismiss("editWhatIfMeta", {
    title, hypothesis,
  }, submitting, dialogStore.getState().closeEditWhatIfMeta);

  useEffect(() => {
    if (!dialog.open) return;
    initialDraft.current = {
      title: formatWhatIfFriendlyName(branchId, detail?.title),
      hypothesis: detail?.hypothesis ?? "",
    };
    const draft = initialDraft.current;
    setTitle(draft.title);
    setHypothesis(draft.hypothesis);
    setSubmitting(false);
    const raf = requestAnimationFrame(() => {
      titleRef.current?.focus();
      titleRef.current?.select();
    });
    return () => cancelAnimationFrame(raf);
  }, [dialog.open, dialog.seq]);

  const handleSubmit = async (ev: React.FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    if (submitting || !branchId) return;
    const trimmedTitle = title.trim();
    if (!trimmedTitle) return;
    setSubmitting(true);
    try {
      const { error } = await callIpcResult("update_what_if_branch_meta", {
        branch_id: branchId,
        title: trimmedTitle,
        hypothesis: hypothesis.trim(),
      }, dialog.scope);
      if (dialogStore.getState().editWhatIfMeta.seq !== dialog.seq) return;
      if (error) {
        showToast(error, "ERROR");
        return;
      }
      dialogStore.getState().closeEditWhatIfMeta();
      renderWhatIfBottomDock(true);
      showToast(`${trimmedTitle}：${t("whatif.metaUpdatedToast")}`, "WHAT-IF");
    } catch (error) {
      showToast(String(error), "ERROR");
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
        id="edit-whatif-meta-modal"
        data-whatif-meta-dialog="true"
        className="sm:max-w-md"
      >
        <form
          id="edit-whatif-meta-form"
          className="flex flex-col gap-3.5"
          onSubmit={(ev) => {
            void handleSubmit(ev);
          }}
        >
          <DialogHeader>
            <DialogTitle>{t("whatif.editMetaTitle")}</DialogTitle>
            <DialogDescription>{t("whatif.editMetaSubtitle")}</DialogDescription>
          </DialogHeader>

          <div className="inline-flex w-fit items-center gap-2 rounded-md border border-border bg-muted/60 px-2.5 py-1 font-mono text-xs text-muted-foreground">
            <span
              className="size-[5px] shrink-0 rounded-full"
              style={{ backgroundColor: token.accentHex }}
            />
            <span>{branchId}</span>
          </div>

          <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
            <span>{t("whatif.titleLabel")}</span>
            <Input
              ref={titleRef}
              id="whatif-edit-title-input"
              type="text"
              value={title}
              onChange={(ev) => setTitle(ev.target.value)}
              placeholder={t("whatif.titlePlaceholder")}
              required
            />
          </label>

          <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
            <span>{t("whatif.hypothesisLabel")}</span>
            <Textarea
              id="whatif-edit-hypothesis-input"
              rows={3}
              value={hypothesis}
              onChange={(ev) => setHypothesis(ev.target.value)}
              placeholder={t("whatif.hypothesisPlaceholder")}
            />
          </label>

          <DialogFooter>
            <Button
              id="cancel-whatif-meta-btn"
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={handleClose}
            >
              <span>{t("modal.cancelBtn")}</span>
            </Button>
            <Button id="submit-whatif-meta-btn" type="submit" disabled={submitting}>
              <span>{t("whatif.editMetaSaveBtn")}</span>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function WhatIfConfirmDialog() {
  const dialog = useStore(dialogStore, (s) => s.whatIfConfirm);
  const storeSnap = useHudStore((s) => s.snapshot);
  const lang = useHudStore((s) => s.lang);
  const zh = lang === "zh";
  const snap = storeSnap ?? wb.SNAP;
  const branchId = dialog.branchId;
  const isPromote = dialog.action === "promote";

  const detail = useMemo(
    () => (snap ? getResolvedWhatIfDetails().find((d) => d.branch_id === branchId) : undefined),
    [snap, branchId, dialog.seq],
  );
  const impact = useMemo(
    () =>
      snap && branchId
        ? computeWhatIfBranchImpactSummary({
            branchId,
            detail,
            steps: snap.scene.what_if_steps?.[branchId],
            action: isPromote ? "promote" : "discard",
            nodes: snap.scene.nodes ?? [],
            edges: snap.scene.edges ?? [],
          })
        : null,
    [snap, branchId, detail, isPromote],
  );

  const [submitting, setSubmitting] = useState(false);
  useEffect(() => {
    if (dialog.open) setSubmitting(false);
  }, [dialog.open, dialog.seq]);

  const token = getWhatIfBranchVisualToken(branchId);
  const friendlyName = formatWhatIfFriendlyName(branchId, detail?.title);
  const previewNodes = impact?.addedNodes.slice(0, 8) ?? [];
  const remainingNodes = Math.max(0, (impact?.addedNodes.length ?? 0) - previewNodes.length);
  const targetDisplayPath = isPromote
    ? impact?.targetRelPath || (detail?.case_id ? `cases/${detail.case_id}.md` : "cases/")
    : `.keystave/${branchId}.md`;

  const handleClose = () => {
    if (submitting) return;
    dialogStore.getState().closeWhatIfConfirm();
  };

  const handleConfirm = async () => {
    if (submitting || !branchId) return;
    setSubmitting(true);
    try {
      const applied = await applyWhatIfBranchAction(
        dialog.action, branchId, dialog.scope, detail?.case_id || impact?.caseId,
      );
      if (applied && dialogStore.getState().whatIfConfirm.seq === dialog.seq) {
        dialogStore.getState().closeWhatIfConfirm();
      }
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
        id="whatif-impact-confirm-modal"
        data-whatif-confirm-dialog="true"
        data-confirm-action={dialog.action}
        className="sm:max-w-lg"
      >
        <DialogHeader>
          <DialogTitle id="whatif-impact-confirm-title">
            {isPromote
              ? zh
                ? `合入推演方案「${friendlyName}」到主线？`
                : `Merge "${friendlyName}" into Mainline?`
              : zh
                ? `放弃推演分支「${friendlyName}」？`
                : `Discard scenario "${friendlyName}"?`}
          </DialogTitle>
          <DialogDescription id="whatif-impact-confirm-desc">
            {t("whatif.impactUndoNote")}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2">
            <span className="inline-flex items-center gap-2 font-mono text-xs text-foreground">
              <span
                className="size-[5px] shrink-0 rounded-full"
                style={{ backgroundColor: token.accentHex }}
              />
              <span>{friendlyName}</span>
              <span className="text-muted-foreground">({branchId})</span>
            </span>
            <span
              id="whatif-impact-target-path"
              className="font-mono text-[11px] text-muted-foreground"
            >
              {tf("whatif.impactTargetFile", { path: targetDisplayPath })}
            </span>
          </div>

          {impact ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/40 px-2 py-1 font-mono text-[11px] text-foreground">
                {tf("whatif.impactAddedNodes", { n: impact.addedNodes.length })}
              </span>
              {impact.simulatedFalsifiedIds.length > 0 ? (
                <span
                  data-impact-pill="falsified"
                  className="inline-flex items-center gap-1.5 rounded-md border border-rose-500/40 bg-rose-500/10 px-2 py-1 font-mono text-[11px] text-rose-300"
                >
                  {tf("whatif.impactFalsifiedLabel", {
                    n: impact.simulatedFalsifiedIds.length,
                  })}
                </span>
              ) : null}
              {impact.simulatedStaleIds.length > 0 ? (
                <span
                  data-impact-pill="stale"
                  className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 font-mono text-[11px] text-amber-200"
                >
                  {tf("whatif.impactStaleLabel", {
                    n: impact.simulatedStaleIds.length,
                  })}
                </span>
              ) : null}
              {isPromote &&
              impact.simulatedFalsifiedIds.length === 0 &&
              impact.simulatedStaleIds.length === 0 ? (
                <span className="text-xs text-muted-foreground">
                  {t("whatif.impactNoNegative")}
                </span>
              ) : null}
            </div>
          ) : null}

          {previewNodes.length > 0 ? (
            <div
              id="whatif-impact-preview-list"
              className="flex max-h-48 flex-col gap-1.5 overflow-y-auto rounded-lg border border-border bg-muted/30 p-2.5"
            >
              {previewNodes.map((n) => (
                <div
                  key={n.nodeId}
                  className="flex items-baseline gap-2 text-xs leading-snug text-foreground"
                >
                  <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                    [{n.kind}] #{n.nodeId}
                  </span>
                  {n.relationSummary ? (
                    <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                      {n.relationSummary}
                    </span>
                  ) : null}
                  <span className="min-w-0 flex-1 truncate">{n.content}</span>
                </div>
              ))}
              {remainingNodes > 0 ? (
                <div className="pt-1 font-mono text-[11px] text-muted-foreground">
                  {tf("whatif.impactMoreNodes", { n: remainingNodes })}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        <DialogFooter>
          <Button
            id="cancel-whatif-impact-confirm-btn"
            type="button"
            variant="outline"
            disabled={submitting}
            onClick={handleClose}
          >
            <span>{t("modal.cancelBtn")}</span>
          </Button>
          <Button
            id="submit-whatif-impact-confirm-btn"
            type="button"
            variant={isPromote ? "default" : "destructive"}
            disabled={submitting}
            onClick={() => {
              void handleConfirm();
            }}
          >
            <span>
              {isPromote ? t("whatif.confirmPromoteBtn") : t("whatif.confirmDiscardBtn")}
            </span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
