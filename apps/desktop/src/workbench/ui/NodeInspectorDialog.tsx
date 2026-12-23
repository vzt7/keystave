import { cn } from "cn";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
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
import { Switch } from "#components/ui/switch";
import { Textarea } from "#components/ui/textarea";
import { resolveNodeTypeLabel } from "../../codemirrorKeystavePlugin.ts";
import {
  normalizeEntitySeed,
  renderEntityAvatarDataUri,
  resolveEntityAvatarChoice,
} from "../../entityAvatar.ts";
import { localDateString } from "../../lib/localDate.ts";
import { listModeCompletionKinds } from "../../modeCatalog.ts";
import {
  type AuthoredEdgeRelation,
  type AuthoredNodeEdge,
  collectNodeCardEntities,
  reconstructNodeAuthoredEdges,
} from "../canvas/detailCard/detailCardModel.ts";
import { dialogStore } from "../core/dialogStore.ts";
import { showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { callIpcResult } from "../core/ipc.ts";
import { openActionConfirmModal } from "../core/modals.ts";
import { wb } from "../core/state.ts";
import {
  entityAvatarStore,
  resolveEntityAvatarProjectKey,
} from "../sidebar/entityAvatarStore.ts";
import { inspectorNode } from "../editor/nodeInspectorModal.ts";
import { useDraftDismiss } from "./useDraftDismiss.ts";
import { useHudStore } from "./useHudStore.ts";

type InspectorEdgeRelation = AuthoredEdgeRelation;
type DraftEdge = AuthoredNodeEdge;

const EDGE_RELATIONS: readonly InspectorEdgeRelation[] = [
  "causes",
  "supports",
  "depends_on",
  "links",
  "falsifies",
  "supersedes",
];

const MATURITY_OPTIONS: Array<{ value: string; labelKey: string }> = [
  { value: "draft", labelKey: "inspector.maturityDraft" },
  { value: "working", labelKey: "inspector.maturityWorking" },
  { value: "settled", labelKey: "inspector.maturitySettled" },
];

function cleanId(raw: string | null | undefined): string {
  return (raw ?? "").trim().replace(/^#/, "");
}

function parseInspectorEntitiesText(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[,，\s]+/)
        .map((s) => s.trim().replace(/^@/, ""))
        .filter(Boolean),
    ),
  );
}

function isLineFoldedInActiveFile(
  activeFileContent: string | undefined,
  nodeId: string,
  lineNumber: number | undefined,
): boolean {
  const content = activeFileContent ?? "";
  if (!content || !lineNumber || lineNumber <= 0) return false;
  const line = content.split("\n")[lineNumber - 1] ?? "";
  return line.includes(`#${nodeId}`) && /\bfolded\b/i.test(line);
}

function relationLabel(rel: InspectorEdgeRelation, lang: "zh" | "en"): string {
  switch (rel) {
    case "causes":
      return lang === "zh" ? "<- causes (由对方导致)" : "<- causes";
    case "supports":
      return lang === "zh" ? "<- supports (受对方支撑)" : "<- supports";
    case "depends_on":
      return lang === "zh" ? "<- depends_on (依赖对方)" : "<- depends_on";
    case "links":
      return lang === "zh" ? "-> links (关联对方)" : "-> links";
    case "falsifies":
      return lang === "zh" ? "! falsifies (证伪对方)" : "! falsifies";
    case "supersedes":
      return lang === "zh" ? "! supersedes (取代对方)" : "! supersedes";
  }
}

export function NodeInspectorDialog() {
  const dialog = useStore(dialogStore, (s) => s.nodeInspector);
  const actionConfirmOpen = useStore(dialogStore, (s) => s.actionConfirm.isOpen);
  const storeSnap = useHudStore((s) => dialog.open ? s.snapshot : null);
  const lang = useHudStore((s) => s.lang);
  const snap = storeSnap ?? wb.SNAP;
  const avatarProjectKey = resolveEntityAvatarProjectKey(snap?.active_project_id);
  const projectAvatars = useStore(entityAvatarStore, (s) => s.byProject[avatarProjectKey]);

  const branchId = dialog.branchId || "main";
  const caseId = dialog.caseId;
  const targetCleanId = cleanId(dialog.nodeId);

  const editSnap = dialog.open && dialog.mode === "edit" ? snap : null;
  const existingNode = useMemo(
    () => editSnap && targetCleanId ? inspectorNode(editSnap, branchId, targetCleanId) : undefined,
    [editSnap?.scene.nodes, targetCleanId, branchId],
  );

  const origNodeId = existingNode ? cleanId(existingNode.node_id) : "";
  const isEditing = dialog.mode === "edit";
  const canPromote = Boolean(
    existingNode && branchId === "main" && existingNode.tier !== "principle",
  );

  const kindOptions = useMemo(() => {
    const completionKinds = listModeCompletionKinds(snap?.active_mode_schema);
    const modeId = snap?.active_mode_schema?.id ?? snap?.overview?.active_mode;
    const opts = completionKinds.map((item) => {
      const lbl = resolveNodeTypeLabel(item.tag, modeId, lang);
      return {
        value: item.tag,
        label: `${lbl} [${item.tag}]`,
      };
    });
    const existingKind = existingNode?.kind;
    if (existingKind && !opts.some((o) => o.value === existingKind)) {
      opts.unshift({
        value: existingKind,
        label: `[${existingKind}] (${t("legend.class.unclassified")})`,
      });
    }
    if (opts.length === 0) {
      opts.push({ value: "fact", label: "fact [fact]" });
    }
    return opts;
  }, [snap?.active_mode_schema, snap?.overview?.active_mode, lang, existingNode?.kind]);

  const [nodeIdInput, setNodeIdInput] = useState("");
  const original = useRef<{
    content: string;
    kind: string;
    maturity: string;
    eventDate: string;
    entitiesText: string;
    sourcesText: string;
    isFolded: boolean;
    edges: DraftEdge[];
  } | null>(null);
  const [kind, setKind] = useState("fact");
  const [maturity, setMaturity] = useState("working");
  const [eventDate, setEventDate] = useState("");
  const [entitiesText, setEntitiesText] = useState("");
  const [content, setContent] = useState("");
  const [draftEdges, setDraftEdges] = useState<DraftEdge[]>([]);
  const [sourcesText, setSourcesText] = useState("");
  const [isFolded, setIsFolded] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const contentRef = useRef<HTMLTextAreaElement>(null);
  const { initialDraft, handleClose } = useDraftDismiss("nodeInspector", {
    nodeIdInput, content, kind, maturity, eventDate, entitiesText, sourcesText, isFolded, edges: draftEdges,
  }, submitting, dialogStore.getState().closeNodeInspector);

  useEffect(() => {
    if (!dialog.open) return;
    const activeSnap = storeSnap ?? wb.SNAP;
    const matchedNode =
      dialog.mode === "edit" && targetCleanId
        ? activeSnap && inspectorNode(activeSnap, branchId, targetCleanId)
        : undefined;
    const matchedOrigId = matchedNode ? cleanId(matchedNode.node_id) : "";
    const completionKinds = listModeCompletionKinds(activeSnap?.active_mode_schema);
    const preferredKind = dialog.defaultKind?.trim();
    const initialKind = matchedNode?.kind || preferredKind || completionKinds[0]?.tag || "fact";

    const initial = {
      content: matchedNode?.content ?? "",
      kind: initialKind,
      maturity: matchedNode?.maturity ?? dialog.defaultMaturity ?? "working",
      eventDate: matchedNode ? (matchedNode.event_time ?? "").slice(0, 10) : localDateString(),
      entitiesText: matchedNode && activeSnap
        ? (matchedNode.entities ?? collectNodeCardEntities(activeSnap.scene.entity_ribbons, matchedOrigId)).join(", ")
        : "",
      sourcesText: (matchedNode?.sources ?? []).join("\n"),
      isFolded: matchedNode?.is_folded ?? Boolean(matchedNode && isLineFoldedInActiveFile(
        activeSnap?.active_file_content, matchedOrigId, matchedNode.line_number,
      )),
      edges: matchedNode ? reconstructNodeAuthoredEdges(activeSnap?.scene.edges, matchedOrigId, branchId) : [],
    };
    original.current = matchedNode ? initial : null;
    const id = dialog.mode === "edit" ? targetCleanId : "";
    initialDraft.current = { ...initial, nodeIdInput: id };
    setNodeIdInput(id);
    setKind(initialKind);
    setMaturity(initial.maturity);
    setEventDate(initial.eventDate);
    setEntitiesText(initial.entitiesText);
    setContent(matchedNode?.content ?? "");
    setDraftEdges(initial.edges);
    setSourcesText(initial.sourcesText);
    setIsFolded(initial.isFolded);
    setSubmitting(false);

    const raf = requestAnimationFrame(() => {
      contentRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [dialog.open, dialog.seq]);

  const scopeLabel = branchId === "main" ? `cases/${caseId}.md` : `${branchId} / ${caseId}`;
  const selectedKindLabel =
    kindOptions.find((o) => o.value === kind)?.label ?? `[${kind}]`;
  const selectedMaturityLabel = t(
    MATURITY_OPTIONS.find((o) => o.value === maturity)?.labelKey ??
      "inspector.maturityWorking",
  );
  const handleRequestDelete = () => {
    if (!origNodeId || !caseId) return;
    const nodeId = origNodeId;
    const targetCaseId = caseId;
    const targetBranchId = branchId;
    openActionConfirmModal({
      scope: dialog.scope,
      actionKey: `delete-structured-node::${targetBranchId}::${nodeId}`,
      tone: "danger",
      title: t("confirm.deleteStructuredNodeTitle"),
      description: t("confirm.deleteStructuredNodeDesc"),
      targetBadge: `#${nodeId} (${
        targetBranchId === "main" ? `cases/${targetCaseId}.md` : targetBranchId
      })`,
      confirmLabel: t("inspector.deleteBtn"),
      onConfirm: async () => {
        const { error } = await callIpcResult("delete_structured_node", {
          case_id: targetCaseId,
          node_id: nodeId,
          branch_id: targetBranchId,
        }, dialog.scope);
        if (error) {
          showToast(error, "ERROR");
          return;
        }
        if (dialogStore.getState().nodeInspector.seq !== dialog.seq) return;
        dialogStore.getState().closeNodeInspector();
        showToast(t("inspector.deletedToast").replace("{id}", `#${nodeId}`), "DELETED");
      },
    });
  };

  const handleRequestPromote = () => {
    if (!origNodeId || !caseId || branchId !== "main") return;
    const nodeId = origNodeId;
    const targetCaseId = caseId;
    openActionConfirmModal({
      scope: dialog.scope,
      actionKey: `promote-principle::${targetCaseId}::${nodeId}`,
      tone: "valid",
      title: t("confirm.promotePrincipleTitle"),
      description: t("confirm.promotePrincipleDesc"),
      targetBadge: `#${nodeId} -> principles/core-principles.md`,
      confirmLabel: t("inspector.promotePrincipleBtn"),
      onConfirm: async () => {
        const { error } = await callIpcResult("promote_node_to_principle", {
          case_id: targetCaseId,
          node_id: nodeId,
        }, dialog.scope);
        if (error) {
          showToast(error, "ERROR");
          return;
        }
        if (dialogStore.getState().nodeInspector.seq !== dialog.seq) return;
        dialogStore.getState().closeNodeInspector();
        showToast(t("inspector.promotedToast").replace("{id}", `#${nodeId}`), "PRINCIPLE");
      },
    });
  };

  const parsedEntities = useMemo(
    () => parseInspectorEntitiesText(entitiesText),
    [entitiesText],
  );
  const quickPickEntities = useMemo(() => {
    const activeSet = new Set(parsedEntities.map((e) => e.toLowerCase()));
    const result: string[] = [];
    for (const rawName of snap?.entity_names ?? []) {
      const clean = rawName.replace(/^@/, "").trim();
      if (!clean || /\s/.test(clean) || activeSet.has(clean.toLowerCase())) continue;
      activeSet.add(clean.toLowerCase());
      result.push(clean);
      if (result.length >= 8) break;
    }
    return result;
  }, [snap?.entity_names, parsedEntities]);

  const handleRemoveEntityToken = (entityName: string) => {
    const remaining = parsedEntities.filter((item) => item !== entityName);
    setEntitiesText(remaining.join(", "));
  };

  const handleAppendEntityToken = (entityName: string) => {
    const clean = entityName.replace(/^@/, "").trim();
    if (!clean) return;
    if (parsedEntities.some((item) => item.toLowerCase() === clean.toLowerCase())) return;
    setEntitiesText(entitiesText.trim() ? `${entitiesText.trim()}, ${clean}` : clean);
  };

  const handleSubmit = async (ev: React.FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    if (submitting) return;
    const activeSnap = storeSnap ?? wb.SNAP;
    if (!activeSnap || activeSnap.read_only_newer_format) return;

    const trimmedContent = content.trim();
    if (!trimmedContent) return;
    if (/[\r\n]/.test(trimmedContent)) {
      showToast(t("inspector.singleLine"), "ERROR");
      return;
    }

    const resolvedKind = (kind || "fact").trim();
    const previous = original.current;
    if (isEditing && (!previous || !existingNode)) {
      showToast(lang === "zh" ? "找不到原节点，请重新打开检查器。" : "Node unavailable. Reopen the inspector.", "ERROR");
      return;
    }
    const resolvedMaturity = (maturity || "working").trim();
    const resolvedEventTime = eventDate.trim() || null;

    const entities = parseInspectorEntitiesText(entitiesText);
    const sources = Array.from(
      new Set(
        sourcesText
          .split(/\r?\n/)
          .map((s) => s.trim().replace(/^-\s*/, "").replace(/^@?source:\s*/i, ""))
          .filter(Boolean),
      ),
    );

    // The scene may omit folded peers. Send just the edges changed in this dialog.
    const edgeKey = (edge: DraftEdge) => `${edge.relation}:${edge.targetId}`;
    const oldEdges = new Set(previous?.edges.map(edgeKey));
    const currentEdges = new Set(draftEdges.map(edgeKey));
    const removeEdges = [...oldEdges].filter((key) => !currentEdges.has(key));
    const addedEdges = draftEdges.filter((edge) => !oldEdges.has(edgeKey(edge)));
    const bucket = (rel: InspectorEdgeRelation) =>
      addedEdges.filter((e) => e.relation === rel).map((e) => `#${e.targetId}`);

    setSubmitting(true);
    try {
      const { error, result } = await callIpcResult("upsert_structured_node", {
        case_id: caseId,
        branch_id: branchId,
        create_only: !isEditing,
        ...(previous ? { expected_content: previous.content, expected_kind: previous.kind } : {}),
        ...(removeEdges.length ? { remove_edges: removeEdges } : {}),
        node: {
          id: isEditing ? targetCleanId : cleanId(nodeIdInput),
          kind: resolvedKind,
          ...(previous?.maturity !== maturity ? { maturity: resolvedMaturity } : {}),
          ...(previous?.eventDate !== eventDate ? { event_time: resolvedEventTime } : {}),
          ...(previous?.isFolded !== isFolded ? { is_folded: isFolded } : {}),
          ...(previous?.entitiesText !== entitiesText ? { entities } : {}),
          ...(previous?.sourcesText !== sourcesText ? { sources } : {}),
          content: trimmedContent,
          ...(!previous || addedEdges.length ? {
            causes: bucket("causes"),
            supports: bucket("supports"),
            depends_on: bucket("depends_on"),
            links: bucket("links"),
            falsifies: bucket("falsifies"),
            supersedes: bucket("supersedes"),
          } : {}),
        },
      }, dialog.scope);
      if (dialogStore.getState().nodeInspector.seq !== dialog.seq) return;
      if (error || !result?.node_id) {
        showToast(error || (lang === "zh" ? "未收到节点 ID，请检查保存结果。" : "Missing node ID. Check the saved document."), "ERROR");
        return;
      }
      dialogStore.getState().closeNodeInspector();
      showToast(t("inspector.savedToast").replace("{id}", `#${result.node_id}`), "SAVED");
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
        if (!open && !actionConfirmOpen) {
          handleClose();
        }
      }}
    >
      <DialogContent
        id="node-inspector-modal"
        data-node-inspector-dialog="true"
        className="max-h-[90vh] overflow-y-auto sm:max-w-2xl"
      >
        <form
          id="node-inspector-form"
          className="flex flex-col gap-3.5"
          onSubmit={(ev) => {
            void handleSubmit(ev);
          }}
        >
          <DialogHeader>
            <DialogTitle id="node-inspector-modal-title">
              {isEditing ? t("inspector.editTitle") : t("inspector.createTitle")}
            </DialogTitle>
            <DialogDescription id="node-inspector-modal-subtitle" className="font-mono text-xs">
              {scopeLabel}
            </DialogDescription>
          </DialogHeader>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
              <span>{t("inspector.idLabel")}</span>
              <Input
                id="node-inspector-id"
                type="text"
                placeholder={lang === "zh" ? "留空自动分配" : "Auto-assign if blank"}
                value={nodeIdInput}
                readOnly={isEditing}
                onChange={(ev) => setNodeIdInput(ev.target.value)}
                className={cn(isEditing && "opacity-70")}
              />
            </label>

            <div className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
              <span>{t("inspector.kindLabel")}</span>
              <Select
                value={kind}
                onValueChange={(next) => setKind(typeof next === "string" ? next : "fact")}
              >
                <SelectTrigger id="node-inspector-kind" aria-label={t("inspector.kindLabel")}>
                  <SelectValue>{() => selectedKindLabel}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {kindOptions.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
              <span>{t("inspector.maturityLabel")}</span>
              <Select
                value={maturity}
                onValueChange={(next) =>
                  setMaturity(typeof next === "string" ? next : "working")
                }
              >
                <SelectTrigger
                  id="node-inspector-maturity"
                  aria-label={t("inspector.maturityLabel")}
                >
                  <SelectValue>{() => selectedMaturityLabel}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {MATURITY_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {t(opt.labelKey)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
              <span>{t("inspector.dateLabel")}</span>
              <Input
                id="node-inspector-date"
                type="date"
                value={eventDate}
                onChange={(ev) => setEventDate(ev.target.value)}
              />
            </label>

            <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
              <span>{t("inspector.entitiesLabel")}</span>
              <Input
                id="node-inspector-entities"
                type="text"
                placeholder={lang === "zh" ? "供应商A, 客户B" : "Alice, Vendor B"}
                value={entitiesText}
                onChange={(ev) => setEntitiesText(ev.target.value)}
              />
            </label>
          </div>

          {parsedEntities.length > 0 || quickPickEntities.length > 0 ? (
            <div
              id="node-inspector-entities-preview"
              data-inspector-entities-preview="true"
              className="flex flex-wrap items-center gap-1.5"
            >
              {parsedEntities.map((ent) => {
                const avatarOverride = projectAvatars?.[normalizeEntitySeed(ent)] ?? null;
                const avatarChoice = resolveEntityAvatarChoice(ent, avatarOverride);
                return (
                  <span
                    key={`selected::${ent}`}
                    data-inspector-entity-chip={ent}
                    className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card py-0.5 pr-1 pl-1 text-xs font-normal text-foreground"
                  >
                    <span
                      data-avatar-style={`dicebear-${avatarChoice.styleId}`}
                      data-entity-seed={avatarChoice.seed}
                      className="inline-flex size-[15px] shrink-0 items-center justify-center overflow-hidden rounded-[3.5px] bg-[#0d0d0c]"
                    >
                      <img
                        src={renderEntityAvatarDataUri(ent, 16, avatarOverride)}
                        width={15}
                        height={15}
                        alt=""
                        aria-hidden="true"
                        draggable={false}
                        className="block size-full object-cover"
                      />
                    </span>
                    <span className="max-w-[140px] truncate font-mono text-[11px]">@{ent}</span>
                    <button
                      type="button"
                      data-remove-inspector-entity={ent}
                      aria-label={`remove ${ent}`}
                      className="inline-flex size-4 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      onClick={() => handleRemoveEntityToken(ent)}
                    >
                      <Icon name="close" className="size-3" />
                    </button>
                  </span>
                );
              })}
              {quickPickEntities.map((ent) => {
                const avatarOverride = projectAvatars?.[normalizeEntitySeed(ent)] ?? null;
                const avatarChoice = resolveEntityAvatarChoice(ent, avatarOverride);
                return (
                  <button
                    key={`quick::${ent}`}
                    type="button"
                    data-inspector-entity-quick-pick={ent}
                    className="inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-muted/30 py-0.5 pr-2 pl-1 text-xs font-normal text-muted-foreground transition-colors hover:border-border hover:bg-muted/60 hover:text-foreground"
                    onClick={() => handleAppendEntityToken(ent)}
                  >
                    <span
                      data-avatar-style={`dicebear-${avatarChoice.styleId}`}
                      data-entity-seed={avatarChoice.seed}
                      className="inline-flex size-[14px] shrink-0 items-center justify-center overflow-hidden rounded-[3.5px] bg-[#0d0d0c]"
                    >
                      <img
                        src={renderEntityAvatarDataUri(ent, 14, avatarOverride)}
                        width={14}
                        height={14}
                        alt=""
                        aria-hidden="true"
                        draggable={false}
                        className="block size-full object-cover"
                      />
                    </span>
                    <span className="max-w-[130px] truncate font-mono text-[11px]">+ @{ent}</span>
                  </button>
                );
              })}
            </div>
          ) : null}

          <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
            <span>{t("inspector.contentLabel")}</span>
            <Textarea
              ref={contentRef}
              id="node-inspector-content"
              rows={3}
              value={content}
              onChange={(ev) => setContent(ev.target.value)}
              required
            />
          </label>

          <InspectorEdges
            key={dialog.seq}
            branchId={branchId}
            originalId={origNodeId}
            draftEdges={draftEdges}
            setDraftEdges={setDraftEdges}
          />

          <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
            <span>{t("inspector.sourcesLabel")}</span>
            <Textarea
              id="node-inspector-sources"
              rows={2}
              value={sourcesText}
              onChange={(ev) => setSourcesText(ev.target.value)}
              placeholder='sources/notes.md#L1-L10 "Title"'
            />
          </label>

          <div className="flex items-center gap-2.5">
            <Switch
              id="node-inspector-folded"
              checked={isFolded}
              onCheckedChange={setIsFolded}
              aria-label={t("inspector.foldedLabel")}
            />
            <label
              htmlFor="node-inspector-folded"
              className="cursor-pointer text-xs text-muted-foreground select-none"
            >
              {t("inspector.foldedLabel")}
            </label>
          </div>

          <DialogFooter className="sm:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              {isEditing ? (
                <Button
                  id="node-inspector-delete-btn"
                  type="button"
                  variant="destructive"
                  disabled={submitting}
                  onClick={handleRequestDelete}
                >
                  {t("inspector.deleteBtn")}
                </Button>
              ) : null}
              {canPromote ? (
                <Button
                  id="node-inspector-promote-btn"
                  type="button"
                  variant="outline"
                  disabled={submitting}
                  onClick={handleRequestPromote}
                >
                  {t("inspector.promotePrincipleBtn")}
                </Button>
              ) : null}
            </div>
            <div className="flex items-center justify-end gap-2">
              <Button
                id="cancel-node-inspector-btn"
                type="button"
                variant="outline"
                disabled={submitting}
                onClick={handleClose}
              >
                <span>{t("modal.cancelBtn")}</span>
              </Button>
              <Button id="submit-node-inspector-btn" type="submit" disabled={submitting}>
                <span id="submit-node-inspector-label">
                  {isEditing ? t("inspector.saveBtn") : t("inspector.createBtn")}
                </span>
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// Keep the draft in the dialog. The portal owns the graph index and the
// pickers through its exit animation, releasing both when it unmounts.
const InspectorEdges = memo(function InspectorEdges({
  branchId, originalId, draftEdges, setDraftEdges,
}: {
  branchId: string;
  originalId: string;
  draftEdges: DraftEdge[];
  setDraftEdges: React.Dispatch<React.SetStateAction<DraftEdge[]>>;
}) {
  const scene = useHudStore((s) => s.snapshot?.scene) ?? wb.SNAP?.scene;
  const lang = useHudStore((s) => s.lang);
  const steps = scene?.what_if_steps?.[branchId];
  const peers = useMemo(() => {
    const nodes = scene?.nodes ?? [];
    const byId = new Map(nodes.filter(n => n.branch_id === "main").map(n => [cleanId(n.node_id), n]));
    if (branchId !== "main") {
      // A folded local step also shadows the main ID, even without a scene row.
      for (const step of steps ?? []) byId.delete(cleanId(step.node_id));
      for (const n of nodes) if (n.branch_id === branchId && n.is_branch_step !== false) {
        byId.set(cleanId(n.node_id), n);
      }
    }
    return byId;
  }, [scene?.nodes, steps, branchId]);

  const candidateTargets = useMemo(() => {
    const opts: Array<{ value: string; label: string }> = [];
    for (const [nid, n] of peers) {
      if (!nid || nid === originalId) continue;
      const snippet = n.content.length > 36 ? `${n.content.slice(0, 36)}…` : n.content;
      opts.push({ value: nid, label: `${snippet} (#${nid})` });
    }
    return opts;
  }, [peers, originalId]);

  const [edgeRel, setEdgeRel] = useState<InspectorEdgeRelation>("causes");
  const [edgeTargetId, setEdgeTargetId] = useState(() => candidateTargets[0]?.value ?? "");
  const selectedEdgeRelLabel = relationLabel(edgeRel, lang);
  const selectedEdgeTargetLabel =
    candidateTargets.find((o) => o.value === edgeTargetId)?.label ??
    (edgeTargetId ? `#${edgeTargetId}` : "");

  const handleAddEdge = () => {
    const cleanTarget = cleanId(edgeTargetId);
    if (!cleanTarget) return;
    setDraftEdges((prev) => {
      if (prev.some((e) => e.relation === edgeRel && e.targetId === cleanTarget)) {
        return prev;
      }
      return [...prev, { relation: edgeRel, targetId: cleanTarget }];
    });
  };

  const handleRemoveEdge = (idx: number) => {
    setDraftEdges((prev) => prev.filter((_, i) => i !== idx));
  };

  return (
    <div className="flex flex-col gap-2 text-xs font-medium text-muted-foreground">
      <span>{t("inspector.edgesLabel")}</span>
      <div
        id="node-inspector-edges-list"
        className="flex min-h-9 flex-wrap items-center gap-1.5 rounded-lg border border-border bg-muted/40 p-2"
      >
        {draftEdges.length === 0 ? (
          <span className="text-xs font-normal text-muted-foreground">
            {t("inspector.edgesEmpty")}
          </span>
        ) : (
          draftEdges.map((edge, idx) => {
            const peer = peers.get(edge.targetId);
            const preview = peer ? ` (${peer.content.slice(0, 18)})` : "";
            const isNegative =
              edge.relation === "falsifies" || edge.relation === "supersedes";
            return (
              <span
                key={`${edge.relation}::${edge.targetId}`}
                data-edge-chip="true"
                data-edge-negative={isNegative ? "true" : "false"}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-normal",
                  isNegative
                    ? "border-[#f43f5e]/40 bg-[#f43f5e]/10 text-[#fda4af]"
                    : "border-border bg-card text-foreground",
                )}
              >
                <span
                  className={cn(
                    "size-[4.5px] shrink-0 rounded-full",
                    isNegative ? "bg-[#f43f5e]" : "bg-[#45bf82]",
                  )}
                />
                <span className="font-mono text-[11px] font-medium">
                  {edge.relation}
                </span>
                <span className="max-w-[180px] truncate font-mono text-[11px] text-muted-foreground">
                  #{edge.targetId}
                  {preview}
                </span>
                <button
                  type="button"
                  data-remove-edge-idx={idx}
                  aria-label="remove"
                  className="ml-0.5 inline-flex size-4 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  onClick={() => handleRemoveEdge(idx)}
                >
                  <Icon name="close" className="size-3" />
                </button>
              </span>
            );
          })
        )}
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto]">
        <Select
          value={edgeRel}
          onValueChange={(next) =>
            setEdgeRel((typeof next === "string" ? next : "causes") as InspectorEdgeRelation)
          }
        >
          <SelectTrigger id="node-inspector-edge-rel" aria-label={t("inspector.edgesLabel")}>
            <SelectValue>{() => selectedEdgeRelLabel}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {EDGE_RELATIONS.map((rel) => (
              <SelectItem key={rel} value={rel}>
                {relationLabel(rel, lang)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          value={edgeTargetId}
          onValueChange={(next) => setEdgeTargetId(typeof next === "string" ? next : "")}
        >
          <SelectTrigger
            id="node-inspector-edge-target"
            aria-label={t("inspector.addEdgeBtn")}
          >
            <SelectValue>{() => selectedEdgeTargetLabel}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <EdgeTargetItems options={candidateTargets} />
          </SelectContent>
        </Select>

        <Button
          id="node-inspector-edge-add-btn"
          type="button"
          variant="outline"
          disabled={!edgeTargetId}
          onClick={handleAddEdge}
        >
          {t("inspector.addEdgeBtn")}
        </Button>
      </div>
    </div>
  );
});

const EdgeTargetItems = memo(function EdgeTargetItems({
  options,
}: { options: Array<{ value: string; label: string }> }) {
  return options.map((opt) => (
    <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
  ));
});
