// Structured Node Inspector Modal (`#node-inspector-modal`): form-driven editing for `cases/*.md`
// and `what-if/*.md` structured tiers (which are read-only in CodeMirror). Supports creating/editing
// nodes, setting `kind` / `maturity` / `event_time` / `is_folded` / `@entity` / `@source`, editing
// polarized causal edges (`causes`, `supports`, `depends_on`, `links`, `falsifies`, `supersedes`),
// promoting candidate nodes to `principles/*.md`, and deleting nodes (with secondary confirmation).
import { resolveNodeTypeLabel } from "../../codemirrorKeystavePlugin.ts";
import { listModeCompletionKinds } from "../../modeCatalog.ts";
import { Icons } from "../../icons.ts";
import { localDateString } from "../../lib/localDate.ts";
import { collectNodeCardEntities } from "../canvas/detailCard/detailCardModel.ts";
import { escapeHtml, findSnapNode, showToast } from "../core/dom.ts";
import type { OpenNodeInspectorOptions } from "../core/hooks.ts";
import { t } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import { openActionConfirmModal } from "../core/modals.ts";
import { wb } from "../core/state.ts";
import {
  closeActiveCustomSelect,
  refreshAllCustomSelects,
  upgradeSelectToCustomSelect,
} from "../toolbar/customSelect.ts";

type InspectorEdgeRelation =
  | "causes"
  | "supports"
  | "depends_on"
  | "links"
  | "falsifies"
  | "supersedes";

interface DraftEdge {
  relation: InspectorEdgeRelation;
  targetId: string;
}

const cleanId = (raw: string | null | undefined) => (raw ?? "").trim().replace(/^#/, "");

let inspectorMode: "create" | "edit" = "create";
let inspectorCaseId = "";
let inspectorBranchId = "main";
let inspectorOrigNodeId = "";
let draftEdges: DraftEdge[] = [];

function suggestNodeId(kind: string): string {
  const prefix = (kind || "n").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 2) || "n";
  const taken = new Set((wb.SNAP?.scene.nodes ?? []).map((n) => cleanId(n.node_id)));
  for (let i = 1; i < 9999; i++) {
    const candidate = `${prefix}-${String(100 + i)}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${prefix}-${Date.now().toString(36).slice(-4)}`;
}

function isLineFoldedInActiveFile(nodeId: string, lineNumber: number | undefined): boolean {
  const content = wb.SNAP?.active_file_content ?? "";
  if (!content || !lineNumber || lineNumber <= 0) return false;
  const line = content.split("\n")[lineNumber - 1] ?? "";
  return line.includes(`#${nodeId}`) && /\bfolded\b/i.test(line);
}

function relationLabel(rel: InspectorEdgeRelation): string {
  switch (rel) {
    case "causes":
      return wb.currentLang === "zh" ? "<- causes (由对方导致)" : "<- causes";
    case "supports":
      return wb.currentLang === "zh" ? "<- supports (受对方支撑)" : "<- supports";
    case "depends_on":
      return wb.currentLang === "zh" ? "-> depends_on (依赖对方)" : "-> depends_on";
    case "links":
      return wb.currentLang === "zh" ? "-> links (关联对方)" : "-> links";
    case "falsifies":
      return wb.currentLang === "zh" ? "! falsifies (证伪对方)" : "! falsifies";
    case "supersedes":
      return wb.currentLang === "zh" ? "~ supersedes (取代对方)" : "~ supersedes";
  }
}

function renderDraftEdges(): void {
  const listEl = document.getElementById("node-inspector-edges-list");
  if (!listEl) return;
  if (draftEdges.length === 0) {
    listEl.innerHTML = `<span class="ks-inspector-edges-empty">${escapeHtml(t("inspector.edgesEmpty"))}</span>`;
    return;
  }
  listEl.innerHTML = draftEdges
    .map((edge, idx) => {
      const peer = findSnapNode(edge.targetId);
      const preview = peer ? ` · ${peer.content.slice(0, 18)}` : "";
      const isNegative = edge.relation === "falsifies" || edge.relation === "supersedes";
      return `<span class="ks-inspector-edge-chip${isNegative ? " is-negative" : ""}">
        <span class="ks-inspector-edge-rel">${escapeHtml(edge.relation)}</span>
        <span class="ks-inspector-edge-target">#${escapeHtml(edge.targetId)}${escapeHtml(preview)}</span>
        <button type="button" class="ks-inspector-edge-remove" data-remove-edge-idx="${idx}" aria-label="remove">${Icons.close}</button>
      </span>`;
    })
    .join("");

  listEl.querySelectorAll<HTMLElement>("[data-remove-edge-idx]").forEach((btn) => {
    btn.onclick = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const idx = Number(btn.dataset.removeEdgeIdx ?? "-1");
      if (idx >= 0 && idx < draftEdges.length) {
        draftEdges.splice(idx, 1);
        renderDraftEdges();
      }
    };
  });
}

export function openNodeInspectorModal(opts: OpenNodeInspectorOptions): void {
  const modal = document.getElementById("node-inspector-modal");
  if (!modal || !wb.SNAP) return;
  if (wb.SNAP.read_only_newer_format) {
    showToast(t("doc.newerFormatBadge"), "READ-ONLY");
    return;
  }
  closeActiveCustomSelect();

  inspectorMode = opts.mode;
  inspectorBranchId =
    (opts.branchId ?? wb.SNAP.active_branch_id ?? "main").trim() || "main";
  const targetCleanId = cleanId(opts.nodeId);
  const existingNode =
    inspectorMode === "edit" && targetCleanId
      ? wb.SNAP.scene.nodes.find(
          (n) =>
            cleanId(n.node_id) === targetCleanId &&
            ((n.branch_id || "main") === inspectorBranchId ||
              n.branch_id === "main"),
        )
      : undefined;

  const activeFileCaseId = wb.SNAP.active_file_path.startsWith("cases/")
    ? wb.SNAP.active_file_path.replace(/^cases\//, "").replace(/\.md$/, "")
    : "";
  const firstCaseId =
    wb.SNAP.vault_files.find((f) => f.rel_path.startsWith("cases/"))?.id ?? "";
  inspectorCaseId =
    opts.caseId?.trim() ||
    existingNode?.case_id ||
    activeFileCaseId ||
    firstCaseId;
  if (!inspectorCaseId) {
    showToast(t("inspector.noCaseToast"), "WARN");
    return;
  }

  inspectorOrigNodeId = existingNode ? cleanId(existingNode.node_id) : "";

  const titleEl = document.getElementById("node-inspector-modal-title");
  const subtitleEl = document.getElementById("node-inspector-modal-subtitle");
  const submitLabelEl = document.getElementById("submit-node-inspector-label");
  const idInput = document.getElementById("node-inspector-id") as HTMLInputElement | null;
  const kindSelect = document.getElementById("node-inspector-kind") as HTMLSelectElement | null;
  const maturitySelect = document.getElementById("node-inspector-maturity") as HTMLSelectElement | null;
  const dateInput = document.getElementById("node-inspector-date") as HTMLInputElement | null;
  const foldedInput = document.getElementById("node-inspector-folded") as HTMLInputElement | null;
  const entitiesInput = document.getElementById("node-inspector-entities") as HTMLInputElement | null;
  const sourcesInput = document.getElementById("node-inspector-sources") as HTMLTextAreaElement | null;
  const contentInput = document.getElementById("node-inspector-content") as HTMLTextAreaElement | null;
  const edgeTargetSelect = document.getElementById("node-inspector-edge-target") as HTMLSelectElement | null;
  const deleteBtn = document.getElementById("node-inspector-delete-btn") as HTMLButtonElement | null;
  const promoteBtn = document.getElementById("node-inspector-promote-btn") as HTMLButtonElement | null;

  if (titleEl) {
    titleEl.textContent = existingNode
      ? t("inspector.editTitle")
      : t("inspector.createTitle");
  }
  if (subtitleEl) {
    const scopeLabel =
      inspectorBranchId === "main"
        ? `cases/${inspectorCaseId}.md`
        : `${inspectorBranchId} · ${inspectorCaseId}`;
    subtitleEl.textContent = scopeLabel;
  }
  if (submitLabelEl) {
    submitLabelEl.textContent = existingNode
      ? t("inspector.saveBtn")
      : t("inspector.createBtn");
  }

  const kinds = listModeCompletionKinds(wb.SNAP.active_mode_schema);
  const currentKind = existingNode?.kind || kinds[0]?.tag || "fact";
  if (kindSelect) {
    const optionsHtml = kinds.map((item) => {
      const lbl = resolveNodeTypeLabel(
        item.tag,
        wb.SNAP?.active_mode_schema?.id ?? wb.SNAP?.overview?.active_mode,
        wb.currentLang,
      );
      const selected = item.tag === currentKind ? "selected" : "";
      return `<option value="${escapeHtml(item.tag)}" ${selected}>${escapeHtml(lbl)} [${escapeHtml(item.tag)}]</option>`;
    });
    if (currentKind && !kinds.some((k) => k.tag === currentKind)) {
      optionsHtml.unshift(
        `<option value="${escapeHtml(currentKind)}" selected>[${escapeHtml(currentKind)}] (${escapeHtml(t("legend.class.unclassified"))})</option>`,
      );
    }
    kindSelect.innerHTML = optionsHtml.join("");
    upgradeSelectToCustomSelect(kindSelect);
  }

  if (idInput) {
    idInput.value = existingNode ? inspectorOrigNodeId : suggestNodeId(currentKind);
    idInput.readOnly = Boolean(existingNode);
  }
  if (maturitySelect) {
    maturitySelect.value = existingNode?.maturity ?? "working";
    upgradeSelectToCustomSelect(maturitySelect);
  }
  if (dateInput) {
    dateInput.value = existingNode
      ? (existingNode.event_time ?? "").slice(0, 10)
      : localDateString();
  }
  if (foldedInput) {
    foldedInput.checked = existingNode
      ? isLineFoldedInActiveFile(inspectorOrigNodeId, existingNode.line_number)
      : false;
  }
  if (entitiesInput) {
    entitiesInput.value = existingNode
      ? collectNodeCardEntities(wb.SNAP.scene.entity_ribbons, inspectorOrigNodeId).join(", ")
      : "";
  }
  if (sourcesInput) {
    sourcesInput.value = existingNode
      ? (existingNode.sources ?? []).join("\n")
      : "";
  }
  if (contentInput) {
    contentInput.value = existingNode?.content ?? "";
  }

  // Reconstruct authored polarized edges from scene.edges on `inspectorBranchId`
  draftEdges = [];
  if (existingNode) {
    const seen = new Set<string>();
    for (const e of wb.SNAP.scene.edges ?? []) {
      const eb = (e.branch_id || "main").trim() || "main";
      if (eb !== inspectorBranchId) continue;
      const src = cleanId(e.source_id);
      const dst = cleanId(e.target_id);
      const rel = (e.relation || "links").trim().toLowerCase() as InspectorEdgeRelation;
      if (dst === inspectorOrigNodeId && (rel === "causes" || rel === "supports")) {
        const key = `${rel}::${src}`;
        if (!seen.has(key)) {
          seen.add(key);
          draftEdges.push({ relation: rel, targetId: src });
        }
      } else if (
        src === inspectorOrigNodeId &&
        (rel === "depends_on" || rel === "links" || rel === "falsifies" || rel === "supersedes")
      ) {
        const key = `${rel}::${dst}`;
        if (!seen.has(key)) {
          seen.add(key);
          draftEdges.push({ relation: rel, targetId: dst });
        }
      }
    }
  }
  renderDraftEdges();

  if (edgeTargetSelect) {
    const candidates = (wb.SNAP.scene.nodes ?? [])
      .filter((n) => cleanId(n.node_id) !== inspectorOrigNodeId)
      .filter((n) => n.branch_id === "main" || n.branch_id === inspectorBranchId);
    const seenIds = new Set<string>();
    const optsHtml: string[] = [];
    for (const n of candidates) {
      const nid = cleanId(n.node_id);
      if (!nid || seenIds.has(nid)) continue;
      seenIds.add(nid);
      const snippet = n.content.length > 36 ? `${n.content.slice(0, 36)}…` : n.content;
      optsHtml.push(`<option value="${escapeHtml(nid)}">#${escapeHtml(nid)} · ${escapeHtml(snippet)}</option>`);
    }
    edgeTargetSelect.innerHTML = optsHtml.join("");
    upgradeSelectToCustomSelect(edgeTargetSelect);
  }

  const edgeRelSelect = document.getElementById("node-inspector-edge-rel") as HTMLSelectElement | null;
  if (edgeRelSelect) {
    edgeRelSelect.innerHTML = (
      ["causes", "supports", "depends_on", "links", "falsifies", "supersedes"] as const
    )
      .map((r) => `<option value="${r}">${escapeHtml(relationLabel(r))}</option>`)
      .join("");
    upgradeSelectToCustomSelect(edgeRelSelect);
  }
  refreshAllCustomSelects();

  if (deleteBtn) {
    deleteBtn.hidden = !existingNode;
  }
  if (promoteBtn) {
    promoteBtn.hidden = !(
      existingNode &&
      inspectorBranchId === "main" &&
      existingNode.tier !== "principle"
    );
  }

  modal.classList.add("open");
  requestAnimationFrame(() => {
    contentInput?.focus();
  });
}

export function wireNodeInspectorModal(): void {
  const modal = document.getElementById("node-inspector-modal");
  const form = document.getElementById("node-inspector-form") as HTMLFormElement | null;
  if (!modal || !form) return;

  const close = () => {
    closeActiveCustomSelect();
    modal.classList.remove("open");
  };

  document.getElementById("close-node-inspector-btn")?.addEventListener("click", close);
  document.getElementById("cancel-node-inspector-btn")?.addEventListener("click", close);

  document.getElementById("node-inspector-edge-add-btn")?.addEventListener("click", (ev) => {
    ev.preventDefault();
    const relEl = document.getElementById("node-inspector-edge-rel") as HTMLSelectElement | null;
    const targetEl = document.getElementById("node-inspector-edge-target") as HTMLSelectElement | null;
    const rel = (relEl?.value || "causes") as InspectorEdgeRelation;
    const targetId = cleanId(targetEl?.value);
    if (!targetId) return;
    if (!draftEdges.some((e) => e.relation === rel && e.targetId === targetId)) {
      draftEdges.push({ relation: rel, targetId });
      renderDraftEdges();
    }
  });

  document.getElementById("node-inspector-delete-btn")?.addEventListener("click", (ev) => {
    ev.preventDefault();
    if (!inspectorOrigNodeId || !inspectorCaseId) return;
    const nodeId = inspectorOrigNodeId;
    const caseId = inspectorCaseId;
    const branchId = inspectorBranchId;
    openActionConfirmModal({
      actionKey: `delete-structured-node::${branchId}::${nodeId}`,
      tone: "danger",
      title: t("confirm.deleteStructuredNodeTitle"),
      description: t("confirm.deleteStructuredNodeDesc"),
      targetBadge: `#${nodeId} · ${branchId === "main" ? `cases/${caseId}.md` : branchId}`,
      confirmLabel: t("inspector.deleteBtn"),
      onConfirm: async () => {
        await callIpc("delete_structured_node", {
          case_id: caseId,
          node_id: nodeId,
          branch_id: branchId,
        });
        close();
        showToast(t("inspector.deletedToast").replace("{id}", `#${nodeId}`), "DELETED");
      },
    });
  });

  document.getElementById("node-inspector-promote-btn")?.addEventListener("click", (ev) => {
    ev.preventDefault();
    if (!inspectorOrigNodeId || !inspectorCaseId || inspectorBranchId !== "main") return;
    const nodeId = inspectorOrigNodeId;
    const caseId = inspectorCaseId;
    openActionConfirmModal({
      actionKey: `promote-principle::${caseId}::${nodeId}`,
      tone: "valid",
      title: t("confirm.promotePrincipleTitle"),
      description: t("confirm.promotePrincipleDesc"),
      targetBadge: `#${nodeId} -> principles/core-principles.md`,
      confirmLabel: t("inspector.promotePrincipleBtn"),
      onConfirm: async () => {
        await callIpc("promote_node_to_principle", {
          case_id: caseId,
          node_id: nodeId,
        });
        close();
        showToast(t("inspector.promotedToast").replace("{id}", `#${nodeId}`), "PRINCIPLE");
      },
    });
  });

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!wb.SNAP || wb.SNAP.read_only_newer_format) return;

    const idEl = document.getElementById("node-inspector-id") as HTMLInputElement | null;
    const kindEl = document.getElementById("node-inspector-kind") as HTMLSelectElement | null;
    const maturityEl = document.getElementById("node-inspector-maturity") as HTMLSelectElement | null;
    const dateEl = document.getElementById("node-inspector-date") as HTMLInputElement | null;
    const foldedEl = document.getElementById("node-inspector-folded") as HTMLInputElement | null;
    const entitiesEl = document.getElementById("node-inspector-entities") as HTMLInputElement | null;
    const sourcesEl = document.getElementById("node-inspector-sources") as HTMLTextAreaElement | null;
    const contentEl = document.getElementById("node-inspector-content") as HTMLTextAreaElement | null;

    const nodeId = cleanId(idEl?.value) || suggestNodeId(kindEl?.value || "n");
    const kind = (kindEl?.value || "fact").trim();
    const maturity = (maturityEl?.value || "working").trim();
    const eventTime = (dateEl?.value || "").trim() || null;
    const isFolded = Boolean(foldedEl?.checked);
    const content = (contentEl?.value || "").trim();
    if (!content) return;

    const entities = Array.from(
      new Set(
        (entitiesEl?.value || "")
          .split(/[,，\s]+/)
          .map((s) => s.trim().replace(/^@/, ""))
          .filter(Boolean),
      ),
    );
    const sources = Array.from(
      new Set(
        (sourcesEl?.value || "")
          .split(/\r?\n/)
          .map((s) => s.trim().replace(/^-\s*/, "").replace(/^@?source:\s*/i, ""))
          .filter(Boolean),
      ),
    );

    const bucket = (rel: InspectorEdgeRelation) =>
      draftEdges.filter((e) => e.relation === rel).map((e) => `#${e.targetId}`);

    await callIpc("upsert_structured_node", {
      case_id: inspectorCaseId,
      branch_id: inspectorBranchId,
      node: {
        id: nodeId,
        kind,
        maturity,
        event_time: eventTime,
        is_folded: isFolded,
        entities,
        sources,
        content,
        causes: bucket("causes"),
        supports: bucket("supports"),
        depends_on: bucket("depends_on"),
        links: bucket("links"),
        falsifies: bucket("falsifies"),
        supersedes: bucket("supersedes"),
      },
    });
    close();
    showToast(t("inspector.savedToast").replace("{id}", `#${nodeId}`), "SAVED");
  });
}
