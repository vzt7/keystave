import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState, StateEffect, StateField } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  highlightActiveLine,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { createKeystoneLivePreviewExtension } from "./codemirrorKeystonePlugin.ts";
import {
  reassembleMarkdownFrontmatterAndBody,
  splitMarkdownFrontmatterAndBody,
} from "./frontmatterParser.ts";
import { Icons } from "./icons.ts";

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface NodeSpatialLayout {
  node_id: string;
  branch_id: string;
  case_id: string;
  track: string;
  layer: number;
  node_type: string;
  status: string;
  mesh_shape: string;
  event_time: string | null;
  recorded_at: string;
  invalidated_at: string | null;
  content: string;
  line_number: number;
  pos_2d: Vec3;
  pos_2_5d: Vec3;
  pos_3d: Vec3;
}

interface EdgeCurveLayout {
  source_id: string;
  target_id: string;
  branch_id: string;
  polarity: string;
  relation: string;
}

interface VaultFileEntry {
  rel_path: string;
  id: string;
  title: string;
  kind: string;
}

interface ProjectSummary {
  project_id: string;
  name: string;
  mode: string;
  description: string;
  case_count: number;
  node_count: number;
  edge_count: number;
}

interface RuntimeSnapshot {
  active_project_id: string;
  projects: ProjectSummary[];
  active_dimension: "2d" | "2.5d" | "3d";
  active_theme_id: string;
  active_branch_id: string;
  show_what_if_overlay: boolean;
  scrubber_timestamp: string | null;
  highlighted_entity: string | null;
  active_file_path: string;
  active_file_content: string;
  vault_files: VaultFileEntry[];
  entity_names: string[];
  overview: {
    total_cases: number;
    active_nodes: number;
    falsified_nodes: number;
    stale_nodes: number;
    total_edges: number;
    total_principles: number;
    branches: string[];
    recent_mutations: Array<{
      mutation_id: string;
      case_id: string;
      file_path: string;
      source_channel: string;
      summary: string;
      undone: boolean;
      created_at: string;
    }>;
  };
  latest_frame: {
    frame_time_micros: number;
    node_count: number;
    edge_count: number;
    active_visible_nodes_at_scrubber: number;
    restored_falsified_nodes_at_scrubber: number;
  };
  scene: {
    nodes: NodeSpatialLayout[];
    edges: EdgeCurveLayout[];
  };
}

const SCRUB_TIMELINE_POINTS: Array<{ date: string | null; label: string; summary: string }> = [
  { date: "2026-06-17", label: "06-17", summary: "初始事实与立项" },
  { date: "2026-06-18", label: "06-18", summary: "核心假说提出" },
  { date: "2026-06-19", label: "06-19", summary: "关键行动决策" },
  { date: "2026-06-20", label: "06-20", summary: "跨卷下游触发" },
  { date: "2026-06-26", label: "06-26", summary: "铁证证伪与污染" },
  { date: null, label: "LIVE", summary: "当前全局认知" },
];

const setNewlyWovenLinesEffect = StateEffect.define<number[]>();
const newlyWovenLinesField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setNewlyWovenLinesEffect)) {
        const builder: ReturnType<typeof Decoration.line>[] = [];
        const lineRanges: Array<{ from: number }> = [];
        for (const lineNum of e.value) {
          if (lineNum >= 1 && lineNum <= tr.state.doc.lines) {
            const lineObj = tr.state.doc.line(lineNum);
            lineRanges.push({ from: lineObj.from });
            builder.push(Decoration.line({ attributes: { class: "cm-ks-ai-woven-line" } }));
          }
        }
        deco = Decoration.set(
          lineRanges.map((r, i) => builder[i].range(r.from)),
          true,
        );
      }
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

let SNAP: RuntimeSnapshot | null = null;
let editorView: EditorView | null = null;
let isApplyingRemoteDoc = false;
let lastLoadedFilePath = "";
let lastLoadedFullContent = "";
let currentRawFrontmatterBlock = "";
let currentFrontmatterLineCount = 0;
let showRawYamlDrawer = false;
let saveDebounceTimer: ReturnType<typeof setTimeout> | null = null;

// Canvas & View State
let activeViewMode: "2d" | "3d" = "3d"; // Default to the signature 3D Diorama Engine (or switchable to 2D Layered Board)
let modeMorph = 1.0; // Smooth 0.0 (2D Layered Board) <-> 1.0 (3D Fixed-Perspective Diorama)
let canvasScope: "project" | "file" = "project"; // Whole-project multi-doc panorama vs single active doc
let showProjectOverviewDrawer = false;

let focusedNodeId: string | null = null;
let hoveredNodeId: string | null = null;
const nodeHoverLiftMap = new Map<string, number>(); // Smooth per-node hover lift animation

// Critically damped spring camera state
let panX = 40;
let panY = 28;
let targetPanX = 40;
let targetPanY = 28;
let zoom = 0.92;
let targetZoom = 0.92;

// Subtle mouse parallax for 3D Diorama mode
let mouseNormX = 0;
let mouseNormY = 0;
let smoothParallaxX = 0;
let smoothParallaxY = 0;

interface ScreenNodeHitBox {
  node_id: string;
  case_id: string;
  line_number: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface ScreenTerritoryHitBox {
  case_id: string;
  rel_path: string;
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

let renderedNodeHitBoxes: ScreenNodeHitBox[] = [];
let renderedTerritoryHitBoxes: ScreenTerritoryHitBox[] = [];

export function showToast(message: string, badge = "KEYSTONE") {
  const container = document.getElementById("ks-toast-container");
  if (!container) return;
  const toast = document.createElement("div");
  toast.className = "ks-toast-item";
  toast.innerHTML = `<span class="ks-toast-badge">${escapeHtml(badge)}</span><span>${escapeHtml(message)}</span>`;
  container.appendChild(toast);
  requestAnimationFrame(() => {
    toast.classList.add("visible");
  });
  setTimeout(() => {
    toast.classList.remove("visible");
    setTimeout(() => toast.remove(), 260);
  }, 2600);
}

async function callIpc(
  command: string,
  payload: Record<string, unknown> = {},
): Promise<RuntimeSnapshot> {
  const res = await fetch("/api/ipc", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ command, payload }),
  });
  const data = (await res.json()) as RuntimeSnapshot;
  SNAP = data;
  syncWorkspaceUi();
  return data;
}

function initCodeMirrorEditor(mountEl: HTMLElement, initialBodyDoc: string) {
  const startState = EditorState.create({
    doc: initialBodyDoc,
    extensions: [
      lineNumbers({
        formatNumber: (lineNo) => String(lineNo + currentFrontmatterLineCount),
      }),
      highlightActiveLine(),
      history(),
      markdown(),
      newlyWovenLinesField,
      createKeystoneLivePreviewExtension({
        onCursorNodeChange: (nodeId) => {
          const cleanId = nodeId ? nodeId.replace(/^#/, "") : null;
          if (cleanId && focusedNodeId !== cleanId) {
            focusedNodeId = cleanId;
            const statusEl = document.getElementById("cursor-node-indicator");
            if (statusEl) {
              statusEl.textContent = `#${cleanId}`;
            }
            updateFloatingNodeInspector();
          }
        },
      }),
      keymap.of([
        ...defaultKeymap,
        ...historyKeymap,
        {
          key: "Mod-k",
          run: () => {
            openInlineCmdKModal();
            return true;
          },
        },
        {
          key: "Mod-s",
          run: (view) => {
            if (SNAP) {
              const fullMd = reassembleMarkdownFrontmatterAndBody(
                currentRawFrontmatterBlock,
                view.state.doc.toString(),
              );
              void saveMarkdownNow(SNAP.active_file_path, fullMd);
              showToast(`Saved ${SNAP.active_file_path}`, "SYNC");
            }
            return true;
          },
        },
      ]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged && !isApplyingRemoteDoc && SNAP) {
          const fileToSave = SNAP.active_file_path;
          const fullMd = reassembleMarkdownFrontmatterAndBody(
            currentRawFrontmatterBlock,
            update.state.doc.toString(),
          );
          setSaveStatus("Editing...");
          if (saveDebounceTimer) {
            clearTimeout(saveDebounceTimer);
          }
          saveDebounceTimer = setTimeout(() => {
            saveDebounceTimer = null;
            void saveMarkdownNow(fileToSave, fullMd);
          }, 380);
        }
      }),
    ],
  });

  editorView = new EditorView({
    state: startState,
    parent: mountEl,
  });

  mountEl.addEventListener("click", (ev) => {
    const target = ev.target as HTMLElement | null;
    if (!target || !target.classList.contains("cm-ks-pill")) return;
    const kind = target.dataset.kind;
    const raw = target.dataset.raw ?? "";
    if (kind === "entity_tag") {
      const entityName = raw.replace(/^@/, "");
      const next = SNAP?.highlighted_entity === entityName ? null : entityName;
      void callIpc("highlight_entity_thread", { entity_name: next });
      showToast(next ? `Entity Thread: @${entityName}` : "Cleared Entity Filter", "ENTITY");
    } else if (kind === "node_id") {
      focusedNodeId = raw.replace(/^#/, "");
      centerCameraOnNode(focusedNodeId);
      updateFloatingNodeInspector();
    }
  });
}

async function saveMarkdownNow(relPath: string, fullMarkdownContent: string) {
  setSaveStatus("Syncing AST & SQLite...");
  const t0 = performance.now();
  lastLoadedFullContent = fullMarkdownContent;
  await callIpc("save_markdown_file", { rel_path: relPath, content: fullMarkdownContent });
  const elapsed = (performance.now() - t0).toFixed(1);
  setSaveStatus(`Synced in ${elapsed}ms`);
}

function setSaveStatus(text: string) {
  const el = document.getElementById("save-status-badge");
  if (el) el.textContent = text;
}

function renderObsidianPropertiesPanel(fullMarkdown: string) {
  const parsed = splitMarkdownFrontmatterAndBody(fullMarkdown);
  currentRawFrontmatterBlock = parsed.rawFrontmatterBlock;
  currentFrontmatterLineCount = parsed.frontmatterLineCount;

  const titleEl = document.getElementById("obs-doc-title");
  if (titleEl) {
    titleEl.textContent = parsed.title;
  }

  const propsGridEl = document.getElementById("obs-properties-grid");
  if (propsGridEl) {
    const entries = Object.entries(parsed.properties).filter(([k]) => k !== "title");
    if (entries.length === 0) {
      propsGridEl.innerHTML = "";
    } else {
      propsGridEl.innerHTML = entries
        .map(([key, val]) => {
          if (key === "tags" && Array.isArray(val)) {
            const tagsHtml = val
              .map((t) => `<span class="obs-tag-pill">${escapeHtml(t)}</span>`)
              .join("");
            return `<div class="obs-prop-row">
              <span class="obs-prop-key">${Icons.tag}<span>tags</span></span>
              <div class="obs-prop-val">${tagsHtml}</div>
            </div>`;
          }
          if (key === "status") {
            const s = String(val);
            return `<div class="obs-prop-row">
              <span class="obs-prop-key">${Icons.activity}<span>status</span></span>
              <div class="obs-prop-val"><span class="obs-status-badge obs-status-${escapeHtml(s)}"><i class="obs-status-dot"></i>${escapeHtml(s)}</span></div>
            </div>`;
          }
          if (key === "summary") {
            return `<div class="obs-prop-row obs-prop-summary-row">
              <span class="obs-prop-key">${Icons.alignLeft}<span>summary</span></span>
              <div class="obs-prop-val obs-prop-summary">${escapeHtml(String(val))}</div>
            </div>`;
          }
          return `<div class="obs-prop-row">
            <span class="obs-prop-key">${Icons.hash}<span>${escapeHtml(key)}</span></span>
            <div class="obs-prop-val obs-prop-mono">${escapeHtml(Array.isArray(val) ? val.join(", ") : val)}</div>
          </div>`;
        })
        .join("");
    }
  }

  const rawYamlPre = document.getElementById("obs-raw-yaml-pre");
  if (rawYamlPre) {
    rawYamlPre.textContent = parsed.rawFrontmatterBlock.trim();
    rawYamlPre.style.display =
      showRawYamlDrawer && parsed.rawFrontmatterBlock ? "block" : "none";
  }

  return parsed.bodyMarkdown;
}

export async function jumpToNodeInProject(caseId: string, fileLineNumber: number, nodeId: string) {
  focusedNodeId = nodeId.replace(/^#/, "");
  updateFloatingNodeInspector();

  if (SNAP) {
    // Check if this node belongs to a different `.md` file than the currently active one!
    const targetFile = findVaultFileForCaseId(caseId);
    if (targetFile && targetFile.rel_path !== SNAP.active_file_path) {
      await callIpc("open_markdown_file", { rel_path: targetFile.rel_path });
      showToast(`Switched editor to ${targetFile.rel_path}`, "CROSS-DOC");
    }
  }

  jumpToEditorLine(fileLineNumber, nodeId);
}

export function jumpToEditorLine(fileLineNumber: number, nodeId?: string) {
  if (!editorView) return;
  const doc = editorView.state.doc;
  const bodyLine = Math.max(1, fileLineNumber - currentFrontmatterLineCount);
  const clampedLine = Math.max(1, Math.min(doc.lines, bodyLine));
  const lineObj = doc.line(clampedLine);

  editorView.dispatch({
    selection: { anchor: lineObj.from, head: lineObj.to },
    effects: [
      EditorView.scrollIntoView(lineObj.from, { y: "center" }),
      setNewlyWovenLinesEffect.of([clampedLine]),
    ],
  });
  editorView.focus();

  if (nodeId) {
    const cleanId = nodeId.replace(/^#/, "");
    focusedNodeId = cleanId;
    const statusEl = document.getElementById("cursor-node-indicator");
    if (statusEl) {
      statusEl.textContent = `#${cleanId} (L${fileLineNumber})`;
    }
  }
}

function findVaultFileForCaseId(caseId: string): VaultFileEntry | undefined {
  if (!SNAP) return undefined;
  return (
    SNAP.vault_files.find((f) => f.id === caseId) ??
    SNAP.vault_files.find((f) => caseId.includes(f.id) || f.id.includes(caseId))
  );
}

function renderAeonTimelineRuler(activeScrubberDate: string | null) {
  const rulerEl = document.getElementById("aeon-timeline-ticks");
  if (!rulerEl) return;

  rulerEl.innerHTML = SCRUB_TIMELINE_POINTS.map((pt, idx) => {
    const isSelected =
      (pt.date === null && activeScrubberDate === null) || pt.date === activeScrubberDate;
    const isPassed =
      activeScrubberDate === null || (pt.date !== null && pt.date <= activeScrubberDate);
    return `<div class="aeon-tick-item ${isSelected ? "active" : ""} ${isPassed ? "passed" : ""}" data-tick-idx="${idx}">
      <div class="aeon-tick-pip"></div>
      <div class="aeon-tick-date">${escapeHtml(pt.label)}</div>
      <div class="aeon-tick-sub">${escapeHtml(pt.summary)}</div>
    </div>`;
  }).join("");

  rulerEl.querySelectorAll<HTMLElement>(".aeon-tick-item").forEach((el) => {
    el.onclick = () => {
      const idx = Number(el.dataset.tickIdx ?? 5);
      const pt = SCRUB_TIMELINE_POINTS[idx];
      const slider = document.getElementById("time-scrubber-input") as HTMLInputElement | null;
      if (slider) slider.value = String(idx);
      const label = document.getElementById("time-scrubber-label");
      if (label) label.textContent = pt?.date ?? "LIVE (Now)";
      void callIpc("set_scrubber_timestamp", { timestamp: pt?.date ?? null });
      showToast(
        pt?.date ? `Time-Travel Scrubber: as of ${pt.date}` : "Time-Travel Scrubber: LIVE",
        "TEMPORAL",
      );
    };
  });
}

function renderProjectOverviewDrawer() {
  const drawerEl = document.getElementById("project-overview-drawer");
  if (!drawerEl || !SNAP) return;

  drawerEl.classList.toggle("open", showProjectOverviewDrawer);
  const activeProj =
    SNAP.projects.find((p) => p.project_id === SNAP?.active_project_id) ?? SNAP.projects[0];

  // Count cross-document causal edges
  const nodeCaseMap = new Map<string, string>();
  for (const n of SNAP.scene.nodes) {
    nodeCaseMap.set(n.node_id, n.case_id);
  }
  let crossDocEdges = 0;
  for (const e of SNAP.scene.edges) {
    const sc = nodeCaseMap.get(e.source_id);
    const tc = nodeCaseMap.get(e.target_id);
    if (sc && tc && sc !== tc) {
      crossDocEdges++;
    }
  }

  // Group node stats per vault file
  const docCardsHtml = SNAP.vault_files
    .map((vf) => {
      const docNodes = SNAP!.scene.nodes.filter(
        (n) =>
          n.branch_id === "main" &&
          (n.case_id === vf.id || (vf.kind === "principle" && n.layer === 5)),
      );
      const activeCount = docNodes.filter((n) => n.status === "active").length;
      const staleCount = docNodes.filter((n) => n.status === "stale").length;
      const falsifiedCount = docNodes.filter((n) => n.status === "falsified").length;
      const isCurrent = vf.rel_path === SNAP!.active_file_path;

      return `<div class="proj-doc-card ${isCurrent ? "active" : ""}" data-rel-path="${escapeHtml(vf.rel_path)}" data-case-id="${escapeHtml(vf.id)}">
        <div class="proj-doc-card-top">
          <span class="proj-doc-kind-badge ${vf.kind}">${vf.kind === "principle" ? "PRINCIPLES" : "CASE DOC"}</span>
          <span class="proj-doc-path">${escapeHtml(vf.rel_path)}</span>
        </div>
        <div class="proj-doc-title">${escapeHtml(vf.title)}</div>
        <div class="proj-doc-stats">
          <span class="stat-pill emerald"><i></i>${activeCount} Active</span>
          ${staleCount > 0 ? `<span class="stat-pill amber"><i></i>${staleCount} Stale</span>` : ""}
          ${falsifiedCount > 0 ? `<span class="stat-pill rose"><i></i>${falsifiedCount} Falsified</span>` : ""}
        </div>
      </div>`;
    })
    .join("");

  drawerEl.innerHTML = `
    <div class="proj-overview-header">
      <div>
        <div class="proj-overview-title-row">
          <span class="proj-mode-tag">${escapeHtml(activeProj?.mode ?? "decision_os")}</span>
          <h3>${escapeHtml(activeProj?.name ?? "Project Panorama")}</h3>
        </div>
        <p class="proj-overview-desc">${escapeHtml(activeProj?.description ?? "")}</p>
      </div>
      <div class="proj-kpi-strip">
        <div class="proj-kpi-box">
          <span class="kpi-val">${SNAP.vault_files.length}</span>
          <span class="kpi-lbl">Documents</span>
        </div>
        <div class="proj-kpi-box emerald">
          <span class="kpi-val">${SNAP.overview.active_nodes}</span>
          <span class="kpi-lbl">Active Nodes</span>
        </div>
        <div class="proj-kpi-box amber">
          <span class="kpi-val">${SNAP.overview.stale_nodes}</span>
          <span class="kpi-lbl">Stale (Tainted)</span>
        </div>
        <div class="proj-kpi-box rose">
          <span class="kpi-val">${SNAP.overview.falsified_nodes}</span>
          <span class="kpi-lbl">Falsified</span>
        </div>
        <div class="proj-kpi-box indigo">
          <span class="kpi-val">${crossDocEdges}</span>
          <span class="kpi-lbl">Cross-Doc Links</span>
        </div>
      </div>
    </div>
    <div class="proj-doc-grid">${docCardsHtml}</div>
  `;

  drawerEl.querySelectorAll<HTMLElement>(".proj-doc-card").forEach((card) => {
    card.onclick = () => {
      const relPath = card.dataset.relPath;
      const caseId = card.dataset.caseId;
      if (caseId) {
        centerCameraOnTerritory(caseId);
      }
      if (relPath) {
        void callIpc("open_markdown_file", { rel_path: relPath });
        showToast(`Focused Territory: ${relPath}`, "TERRITORY");
      }
    };
  });
}

function updateFloatingNodeInspector() {
  const inspectorEl = document.getElementById("canvas-node-inspector");
  if (!inspectorEl || !SNAP) return;

  const targetId = hoveredNodeId ?? focusedNodeId;
  if (!targetId) {
    inspectorEl.classList.remove("visible");
    return;
  }

  const node = SNAP.scene.nodes.find((n) => n.node_id.replace(/^#/, "") === targetId);
  if (!node) {
    inspectorEl.classList.remove("visible");
    return;
  }

  // Find upstream causes and downstream effects
  const fullId = node.node_id.startsWith("#") ? node.node_id : `#${node.node_id}`;
  const upstream: Array<{ id: string; rel: string }> = [];
  const downstream: Array<{ id: string; rel: string }> = [];

  for (const e of SNAP.scene.edges) {
    if (e.target_id === fullId || e.target_id.replace(/^#/, "") === targetId) {
      upstream.push({ id: e.source_id, rel: e.relation });
    }
    if (e.source_id === fullId || e.source_id.replace(/^#/, "") === targetId) {
      downstream.push({ id: e.target_id, rel: e.relation });
    }
  }

  const fileEntry = findVaultFileForCaseId(node.case_id);
  const docLabel = fileEntry ? fileEntry.rel_path : `cases/${node.case_id}.md`;

  const upChips =
    upstream.length > 0
      ? upstream
          .map(
            (u) =>
              `<button class="inspector-chain-chip" data-jump-node="${escapeHtml(u.id)}">${escapeHtml(u.id)} <small>${escapeHtml(u.rel)} ➔</small></button>`,
          )
          .join("")
      : `<span class="inspector-empty">Root Node (无上游依赖)</span>`;

  const downChips =
    downstream.length > 0
      ? downstream
          .map(
            (d) =>
              `<button class="inspector-chain-chip" data-jump-node="${escapeHtml(d.id)}"><small>➔ ${escapeHtml(d.rel)}</small> ${escapeHtml(d.id)}</button>`,
          )
          .join("")
      : `<span class="inspector-empty">Terminal Node (无下游节点)</span>`;

  inspectorEl.innerHTML = `
    <div class="inspector-top">
      <div class="inspector-id-group">
        <span class="inspector-status-dot ${escapeHtml(node.status)}"></span>
        <span class="inspector-id">#${escapeHtml(targetId)}</span>
        <span class="inspector-type-badge">${escapeHtml(node.node_type.toUpperCase())}</span>
        <span class="inspector-status-label ${escapeHtml(node.status)}">${escapeHtml(node.status.toUpperCase())}</span>
      </div>
      <button class="ks-btn inspector-jump-btn" id="inspector-jump-md-btn">L${node.line_number} ↗</button>
    </div>
    <div class="inspector-doc-row">
      <span>${Icons.fileText} ${escapeHtml(docLabel)}</span>
      <span>Event: ${escapeHtml(node.event_time ?? "Always")}</span>
    </div>
    <div class="inspector-content">${escapeHtml(node.content)}</div>
    <div class="inspector-chain-section">
      <div class="inspector-chain-row">
        <span class="chain-lbl">Upstream:</span>
        <div class="chain-chips">${upChips}</div>
      </div>
      <div class="inspector-chain-row">
        <span class="chain-lbl">Downstream:</span>
        <div class="chain-chips">${downChips}</div>
      </div>
    </div>
  `;
  inspectorEl.classList.add("visible");

  const jumpBtn = document.getElementById("inspector-jump-md-btn");
  if (jumpBtn) {
    jumpBtn.onclick = () => {
      void jumpToNodeInProject(node.case_id, node.line_number, node.node_id);
    };
  }

  inspectorEl.querySelectorAll<HTMLElement>(".inspector-chain-chip").forEach((btn) => {
    btn.onclick = () => {
      const nid = (btn.dataset.jumpNode ?? "").replace(/^#/, "");
      const targetNode = SNAP?.scene.nodes.find((n) => n.node_id.replace(/^#/, "") === nid);
      if (targetNode) {
        focusedNodeId = nid;
        centerCameraOnNode(nid);
        void jumpToNodeInProject(targetNode.case_id, targetNode.line_number, targetNode.node_id);
      }
    };
  });
}

function syncWorkspaceUi() {
  if (!SNAP) return;

  // 0. Sync Topbar Project Switcher
  const projSelect = document.getElementById("project-select") as HTMLSelectElement | null;
  if (projSelect && SNAP.projects) {
    projSelect.innerHTML = SNAP.projects
      .map(
        (p) =>
          `<option value="${escapeHtml(p.project_id)}" ${p.project_id === SNAP?.active_project_id ? "selected" : ""}>${escapeHtml(p.name)} (${p.case_count} Cases · ${p.node_count} Nodes)</option>`,
      )
      .join("");
  }

  // 1. Update Left Vault File Explorer
  const fileListEl = document.getElementById("vault-file-list");
  if (fileListEl) {
    fileListEl.innerHTML = SNAP.vault_files
      .map((f) => {
        const isActive = f.rel_path === SNAP?.active_file_path;
        const iconSvg = f.kind === "principle" ? Icons.scale : Icons.fileText;
        return `<li class="tree-item ${isActive ? "active" : ""}" data-rel-path="${escapeHtml(f.rel_path)}" data-case-id="${escapeHtml(f.id)}">
          <span class="tree-icon">${iconSvg}</span>
          <div class="tree-meta">
            <div class="tree-title">${escapeHtml(f.title)}</div>
            <div class="tree-path">${escapeHtml(f.rel_path)}</div>
          </div>
        </li>`;
      })
      .join("");

    fileListEl.querySelectorAll<HTMLElement>(".tree-item").forEach((el) => {
      el.onclick = () => {
        const p = el.dataset.relPath;
        const cid = el.dataset.caseId;
        if (cid) {
          centerCameraOnTerritory(cid);
        }
        if (p) {
          void callIpc("open_markdown_file", { rel_path: p });
        }
      };
    });
  }

  // 2. Update Editor Tab & Obsidian 1.5+ Properties Panel + CodeMirror 6 Body
  const tabTitleEl = document.getElementById("active-tab-filename");
  if (tabTitleEl) {
    tabTitleEl.textContent = SNAP.active_file_path;
  }

  if (
    editorView &&
    (SNAP.active_file_path !== lastLoadedFilePath ||
      SNAP.active_file_content !== lastLoadedFullContent)
  ) {
    const prevFilePath = lastLoadedFilePath;
    const prevBodyLines = editorView.state.doc.toString().split("\n");
    lastLoadedFilePath = SNAP.active_file_path;
    lastLoadedFullContent = SNAP.active_file_content;

    const cleanBody = renderObsidianPropertiesPanel(SNAP.active_file_content);
    const nextBodyLines = cleanBody.split("\n");

    const addedLineNums: number[] = [];
    if (prevFilePath === SNAP.active_file_path) {
      nextBodyLines.forEach((lineText, idx) => {
        if (!prevBodyLines.includes(lineText) && lineText.trim().startsWith("- [")) {
          addedLineNums.push(idx + 1);
        }
      });
    }

    isApplyingRemoteDoc = true;
    editorView.dispatch({
      changes: {
        from: 0,
        to: editorView.state.doc.length,
        insert: cleanBody,
      },
      effects:
        addedLineNums.length > 0 ? [setNewlyWovenLinesEffect.of(addedLineNums)] : [],
    });
    isApplyingRemoteDoc = false;
  }

  // 3. Update @Entity Thread Chips
  const entityContainer = document.getElementById("sidebar-entity-list");
  if (entityContainer) {
    entityContainer.innerHTML = SNAP.entity_names
      .map((name) => {
        const active = SNAP?.highlighted_entity === name;
        return `<button class="entity-chip ${active ? "active" : ""}" data-entity="${escapeHtml(name)}">@${escapeHtml(name)}</button>`;
      })
      .join("");
    entityContainer.querySelectorAll<HTMLElement>(".entity-chip").forEach((btn) => {
      btn.onclick = () => {
        const name = btn.dataset.entity ?? "";
        const next = SNAP?.highlighted_entity === name ? null : name;
        void callIpc("highlight_entity_thread", { entity_name: next });
        showToast(next ? `Entity Thread: @${name}` : "All Entities Visible", "ENTITY");
      };
    });
  }

  // 4. Update Scope Buttons & Dimension Buttons (2D Layered Board vs 3D Diorama Engine)
  const scopeProjBtn = document.getElementById("scope-btn-project");
  const scopeFileBtn = document.getElementById("scope-btn-file");
  if (scopeProjBtn) {
    scopeProjBtn.classList.toggle("active", canvasScope === "project");
    const countSpan = scopeProjBtn.querySelector(".scope-doc-count");
    if (countSpan) countSpan.textContent = `${SNAP.vault_files.length} Docs`;
  }
  if (scopeFileBtn) {
    scopeFileBtn.classList.toggle("active", canvasScope === "file");
  }

  const btn2d = document.getElementById("dim-btn-2d");
  const btn3d = document.getElementById("dim-btn-3d");
  if (btn2d) btn2d.classList.toggle("active", activeViewMode === "2d");
  if (btn3d) btn3d.classList.toggle("active", activeViewMode === "3d");

  // 5. Update Telemetry Badge
  const telemetryEl = document.getElementById("wgpu-telemetry-bar");
  if (telemetryEl) {
    const f = SNAP.latest_frame;
    const restoredBadge =
      f.restored_falsified_nodes_at_scrubber > 0
        ? ` · <span class="restored-pill">Restored +${f.restored_falsified_nodes_at_scrubber}</span>`
        : "";
    const modeTag = activeViewMode === "3d" ? "3D DIORAMA ENGINE" : "2D LAYERED BOARD";
    telemetryEl.innerHTML = `
      <span class="telemetry-chip">${Icons.layers} <strong>${modeTag}</strong></span>
      <span class="telemetry-chip">${SNAP.vault_files.length} Docs · ${f.active_visible_nodes_at_scrubber}/${f.node_count} Nodes · ${f.edge_count} Chains${restoredBadge}</span>
      <span class="telemetry-muted">${(f.frame_time_micros / 1000).toFixed(2)}ms (120fps)</span>
    `;
  }

  // 6. Update Aeon Timeline Ruler & Project Overview Drawer
  renderAeonTimelineRuler(SNAP.scrubber_timestamp);
  renderProjectOverviewDrawer();
  updateFloatingNodeInspector();

  // 7. Update Mutation History & Undo Drawer
  const mutList = document.getElementById("sidebar-mutation-list");
  if (mutList) {
    mutList.innerHTML = SNAP.overview.recent_mutations
      .slice(0, 6)
      .map(
        (m) => `<li class="mutation-card">
          <div class="mut-summary">${escapeHtml(m.summary)}</div>
          <div class="mut-meta">
            <span>${escapeHtml(m.source_channel)}</span>
            <button class="mut-undo-btn" data-mut-id="${escapeHtml(m.mutation_id)}">${Icons.undo} Undo</button>
          </div>
        </li>`,
      )
      .join("");
    mutList.querySelectorAll<HTMLElement>(".mut-undo-btn").forEach((btn) => {
      btn.onclick = async () => {
        await callIpc("undo_last_mutation", { mutation_id: btn.dataset.mutId });
        showToast("Reverted last Markdown & SQLite mutation", "UNDO");
      };
    });
  }
}

function openInlineCmdKModal() {
  const modal = document.getElementById("inline-cmdk-modal");
  const input = document.getElementById("inline-cmdk-input") as HTMLInputElement | null;
  if (modal && input) {
    modal.classList.add("open");
    input.focus();
    input.select();
  }
}

function closeInlineCmdKModal() {
  const modal = document.getElementById("inline-cmdk-modal");
  if (modal) {
    modal.classList.remove("open");
  }
}

// ── Spatial Layout & Camera Centering Helpers ──

interface TerritoryLayoutInfo {
  case_id: string;
  rel_path: string;
  title: string;
  kind: string;
  originX: number;
  originY: number;
}

function computeProjectTerritories(): Map<string, TerritoryLayoutInfo> {
  const map = new Map<string, TerritoryLayoutInfo>();
  if (!SNAP) return map;

  const activeCaseStem = SNAP.active_file_path
    .replace(/^cases\//, "")
    .replace(/^principles\//, "")
    .replace(/\.md$/, "");

  const files =
    canvasScope === "file"
      ? SNAP.vault_files.filter(
          (f) => f.id === activeCaseStem || f.rel_path === SNAP?.active_file_path,
        )
      : SNAP.vault_files;

  files.forEach((vf, idx) => {
    // Arrange Document Territories in clean horizontal/vertical bands so all project docs and cross-doc links are clearly visible
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const originX = col * 680;
    const originY = row * 390;

    map.set(vf.id, {
      case_id: vf.id,
      rel_path: vf.rel_path,
      title: vf.title,
      kind: vf.kind,
      originX,
      originY,
    });
  });

  return map;
}

function computeConnectedSubgraph(seedNodeId: string | null): Set<string> | null {
  if (!seedNodeId || !SNAP) return null;
  const cleanSeed = seedNodeId.replace(/^#/, "");
  const connected = new Set<string>([cleanSeed]);

  // Bidirectional traversal (upstream causes + downstream effects)
  let changed = true;
  letguard = 0;
  while (changed && letguard < 12) {
    changed = false;
    letguard++;
    for (const e of SNAP.scene.edges) {
      const s = e.source_id.replace(/^#/, "");
      const t = e.target_id.replace(/^#/, "");
      if (connected.has(s) && !connected.has(t)) {
        connected.add(t);
        changed = true;
      }
      if (connected.has(t) && !connected.has(s)) {
        connected.add(s);
        changed = true;
      }
    }
  }
  return connected;
}

let letguard = 0;

function centerCameraOnTerritory(caseId: string) {
  const box = renderedTerritoryHitBoxes.find((b) => b.case_id === caseId);
  const canvas = document.getElementById("bitemporal-graph-canvas") as HTMLCanvasElement | null;
  if (!box || !canvas) return;
  const rect = canvas.getBoundingClientRect();
  targetPanX = panX + (rect.width * 0.5 - (box.x + box.w * 0.5));
  targetPanY = panY + (rect.height * 0.5 - (box.y + box.h * 0.5));
}

function centerCameraOnNode(nodeId: string) {
  const cleanId = nodeId.replace(/^#/, "");
  const box = renderedNodeHitBoxes.find((b) => b.node_id === cleanId);
  const canvas = document.getElementById("bitemporal-graph-canvas") as HTMLCanvasElement | null;
  if (!box || !canvas) return;
  const rect = canvas.getBoundingClientRect();
  targetPanX = panX + (rect.width * 0.5 - (box.x + box.w * 0.5));
  targetPanY = panY + (rect.height * 0.5 - (box.y + box.h * 0.5));
}

/**
 * 120fps Unified 2D Layered Board & Fixed-Perspective 3D Diorama Engine
 * - Mode 1 (`2D Board`): Uses the layered 2.5D spatial card layout across Document Territories
 * - Mode 2 (`3D Engine`): Merges 2.5D+3D into a Fixed-Perspective 3D Diorama with:
 *   - 3D Extruded Obsidian Territory Slabs
 *   - 3D Volumetric Multi-Face Node Pedestals + Ground Drop Shadows + Laser Stems
 *   - 3D Arched Catenary Energy Conduits + Floor Shadow Curves + 4-Pass Volumetric Glow + Multi-Comet Pulse Streams
 */
function startDioramaAndBoardLoop() {
  const canvas = document.getElementById("bitemporal-graph-canvas") as HTMLCanvasElement | null;
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  let isDragging = false;
  let dragMoved = false;
  let dragStartX = 0;
  let dragStartY = 0;

  canvas.addEventListener("mousedown", (e) => {
    isDragging = true;
    dragMoved = false;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
  });

  window.addEventListener("mousemove", (e) => {
    const rect = canvas.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      mouseNormX = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
      mouseNormY = ((e.clientY - rect.top) / rect.height - 0.5) * 2;
    }

    if (isDragging) {
      const dx = e.clientX - dragStartX;
      const dy = e.clientY - dragStartY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
        dragMoved = true;
      }
      panX += dx;
      panY += dy;
      targetPanX = panX;
      targetPanY = panY;
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      return;
    }

    // Hover hit-testing for nodes
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    let foundHover: string | null = null;
    for (let i = renderedNodeHitBoxes.length - 1; i >= 0; i--) {
      const b = renderedNodeHitBoxes[i];
      if (mx >= b.x && mx <= b.x + b.w && my >= b.y && my <= b.y + b.h) {
        foundHover = b.node_id;
        break;
      }
    }
    if (foundHover !== hoveredNodeId) {
      hoveredNodeId = foundHover;
      canvas.style.cursor = foundHover ? "pointer" : "grab";
      updateFloatingNodeInspector();
    }
  });

  window.addEventListener("mouseup", () => {
    isDragging = false;
  });

  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.08 : 0.92;
      targetZoom = Math.max(0.42, Math.min(2.2, targetZoom * factor));
      const zoomLabel = document.getElementById("canvas-zoom-label");
      if (zoomLabel) {
        zoomLabel.textContent = `${Math.round(targetZoom * 100)}%`;
      }
    },
    { passive: false },
  );

  canvas.addEventListener("click", (e) => {
    if (dragMoved) return;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    // 1. Check node hitboxes first
    for (let i = renderedNodeHitBoxes.length - 1; i >= 0; i--) {
      const b = renderedNodeHitBoxes[i];
      if (mx >= b.x && mx <= b.x + b.w && my >= b.y && my <= b.y + b.h) {
        focusedNodeId = b.node_id;
        void jumpToNodeInProject(b.case_id, b.line_number, b.node_id);
        return;
      }
    }

    // 2. Check Document Territory Header hitboxes
    for (const tb of renderedTerritoryHitBoxes) {
      if (mx >= tb.x && mx <= tb.x + tb.w && my >= tb.y && my <= tb.y + 38) {
        centerCameraOnTerritory(tb.case_id);
        void callIpc("open_markdown_file", { rel_path: tb.rel_path });
        showToast(`Opened ${tb.title}`, "DOCUMENT");
        return;
      }
    }
  });

  let animTick = 0;

  function renderFrame() {
    animTick += 0.016;

    // Spring interpolation for camera pan, zoom, parallax, and 2D<->3D morphing
    panX += (targetPanX - panX) * 0.16;
    panY += (targetPanY - panY) * 0.16;
    zoom += (targetZoom - zoom) * 0.18;

    const targetMorph = activeViewMode === "3d" ? 1.0 : 0.0;
    modeMorph += (targetMorph - modeMorph) * 0.14;
    if (Math.abs(targetMorph - modeMorph) < 0.002) {
      modeMorph = targetMorph;
    }

    smoothParallaxX += (mouseNormX * 14 * modeMorph - smoothParallaxX) * 0.1;
    smoothParallaxY += (mouseNormY * 10 * modeMorph - smoothParallaxY) * 0.1;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas!.getBoundingClientRect();
    if (
      canvas!.width !== Math.floor(rect.width * dpr) ||
      canvas!.height !== Math.floor(rect.height * dpr)
    ) {
      canvas!.width = Math.floor(rect.width * dpr);
      canvas!.height = Math.floor(rect.height * dpr);
    }

    ctx!.save();
    ctx!.scale(dpr, dpr);

    const w = rect.width;
    const h = rect.height;

    // 1. Background Surface & Perspective Floor Grid
    const theme = SNAP?.active_theme_id ?? "tva_timeline";
    const bgHex =
      theme === "blueprint_cad"
        ? "#07101E"
        : theme === "outer_wilds_stars"
          ? "#07070E"
          : "#09090C";
    ctx!.fillStyle = bgHex;
    ctx!.fillRect(0, 0, w, h);

    // Subtle radial ambient glow in 3D mode
    if (modeMorph > 0.05) {
      const radGrad = ctx!.createRadialGradient(
        w * 0.5 + smoothParallaxX,
        h * 0.45 + smoothParallaxY,
        40,
        w * 0.5,
        h * 0.5,
        Math.max(w, h) * 0.72,
      );
      radGrad.addColorStop(0, `rgba(99, 102, 241, ${0.07 * modeMorph})`);
      radGrad.addColorStop(0.5, `rgba(16, 185, 129, ${0.025 * modeMorph})`);
      radGrad.addColorStop(1, "rgba(9, 9, 12, 0)");
      ctx!.fillStyle = radGrad;
      ctx!.fillRect(0, 0, w, h);
    }

    // Micro-dot grid
    const gridStep = Math.max(16, Math.round(24 * zoom));
    const offsetX = ((panX % gridStep) + gridStep) % gridStep;
    const offsetY = ((panY % gridStep) + gridStep) % gridStep;
    ctx!.fillStyle =
      theme === "blueprint_cad" ? "rgba(56, 189, 248, 0.14)" : "rgba(255, 255, 255, 0.065)";
    for (let gx = offsetX; gx < w; gx += gridStep) {
      for (let gy = offsetY; gy < h; gy += gridStep) {
        ctx!.fillRect(gx, gy, 1.3, 1.3);
      }
    }

    if (SNAP && SNAP.scene) {
      const scrubDate = SNAP.scrubber_timestamp;
      const territories = computeProjectTerritories();
      const spotlightSet = computeConnectedSubgraph(hoveredNodeId ?? focusedNodeId);

      // Fixed-perspective 3D projection function:
      // Smoothly interpolates between 2D Layered Board (modeMorph=0) and 3D Fixed-Perspective Diorama (modeMorph=1)
      const project3D = (wx: number, wy: number, wz: number) => {
        // In 3D mode, apply subtle isometric foreshortening on Y + elevation lift on Z + mouse parallax
        const foreshortenY = 1.0 - 0.16 * modeMorph;
        const isoSkewX = (wy - 220) * -0.09 * modeMorph;
        const sx =
          70 + panX + smoothParallaxX * (1 + wz * 0.012) + (wx + isoSkewX) * zoom;
        const sy =
          84 +
          panY +
          smoothParallaxY * (1 + wz * 0.012) +
          (wy * foreshortenY - wz * 1.15 * modeMorph) * zoom;
        return { sx, sy };
      };

      // Map each visible node to its World (wx, wy, wz) and Screen (sx, sy) coordinates
      const nodeCoords = new Map<
        string,
        {
          sx: number;
          sy: number;
          floorSx: number;
          floorSy: number;
          wx: number;
          wy: number;
          wz: number;
          node: NodeSpatialLayout;
          effectiveStatus: string;
          inSpotlight: boolean;
        }
      >();

      // Group nodes per territory to compute local coordinates cleanly
      const territoryNodeCounter = new Map<string, number>();
      const territoryBounds = new Map<
        string,
        {
          minX: number;
          minY: number;
          maxX: number;
          maxY: number;
          info: TerritoryLayoutInfo;
          nodeCount: number;
        }
      >();

      for (const [tid, tinfo] of territories.entries()) {
        territoryBounds.set(tid, {
          minX: tinfo.originX,
          minY: tinfo.originY,
          maxX: tinfo.originX + 560,
          maxY: tinfo.originY + 280,
          info: tinfo,
          nodeCount: 0,
        });
      }

      for (const n of SNAP.scene.nodes) {
        if (scrubDate && n.event_time && n.event_time > scrubDate && n.recorded_at > scrubDate) {
          continue;
        }

        // Resolve which Document Territory this node belongs to
        let territoryKey = n.case_id;
        if (!territories.has(territoryKey)) {
          const matched = Array.from(territories.values()).find(
            (t) =>
              t.case_id === n.case_id ||
              (t.kind === "principle" && (n.layer === 5 || n.node_type === "principle")),
          );
          if (matched) {
            territoryKey = matched.case_id;
          } else if (canvasScope === "file") {
            continue;
          }
        }

        const tinfo = territories.get(territoryKey);
        if (!tinfo) continue;

        const localIdx = territoryNodeCounter.get(territoryKey) ?? 0;
        territoryNodeCounter.set(territoryKey, localIdx + 1);

        let effectiveStatus = n.status;
        if (
          scrubDate &&
          n.status === "falsified" &&
          n.invalidated_at &&
          n.invalidated_at > scrubDate
        ) {
          effectiveStatus = "active";
        }

        const cleanId = n.node_id.replace(/^#/, "");
        const isHoveredOrFocused = cleanId === hoveredNodeId || cleanId === focusedNodeId;

        // Smooth hover lift spring
        const curLift = nodeHoverLiftMap.get(cleanId) ?? 0;
        const targetLift = isHoveredOrFocused ? 14 : 0;
        const nextLift = curLift + (targetLift - curLift) * 0.22;
        nodeHoverLiftMap.set(cleanId, nextLift);

        // Local layout inside the Document Territory
        const colInTerritory = localIdx % 2;
        const rowInTerritory = Math.floor(localIdx / 2);
        const branchOffsetY = n.branch_id === "main" ? 0 : 115;

        const wx = tinfo.originX + 36 + colInTerritory * 276 + (n.branch_id === "main" ? 0 : 28);
        const wy = tinfo.originY + 62 + rowInTerritory * 124 + branchOffsetY;

        // Epistemic 3D elevation (wz):
        // Decisions & Principles stand on higher 3D pedestals; What-If branches float on an elevated deck
        const baseElevation =
          n.branch_id !== "main"
            ? 38
            : n.layer >= 4
              ? 28
              : n.node_type === "note"
                ? 20
                : 14;
        const wz = baseElevation * modeMorph + nextLift;

        const floorPt = project3D(wx + 115, wy + 44, 0);
        const topPt = project3D(wx + 115, wy + 44, wz);

        const bnd = territoryBounds.get(territoryKey);
        if (bnd) {
          bnd.nodeCount++;
          bnd.maxX = Math.max(bnd.maxX, wx + 266);
          bnd.maxY = Math.max(bnd.maxY, wy + 115);
        }

        const inSpotlight = !spotlightSet || spotlightSet.has(cleanId);

        nodeCoords.set(`${cleanId}::${n.branch_id}`, {
          sx: topPt.sx,
          sy: topPt.sy,
          floorSx: floorPt.sx,
          floorSy: floorPt.sy,
          wx,
          wy,
          wz,
          node: n,
          effectiveStatus,
          inSpotlight,
        });
        if (n.branch_id === "main") {
          nodeCoords.set(cleanId, {
            sx: topPt.sx,
            sy: topPt.sy,
            floorSx: floorPt.sx,
            floorSy: floorPt.sy,
            wx,
            wy,
            wz,
            node: n,
            effectiveStatus,
            inSpotlight,
          });
        }
      }

      // ── Layer 1: Render Document Territory Slabs (2D Zone Plates <-> 3D Beveled Obsidian Slabs) ──
      const nextTerritoryBoxes: ScreenTerritoryHitBox[] = [];
      for (const bnd of territoryBounds.values()) {
        const tl = project3D(bnd.minX, bnd.minY, 0);
        const br = project3D(bnd.maxX, bnd.maxY, 0);
        const slabX = tl.sx;
        const slabY = tl.sy;
        const slabW = Math.max(280 * zoom, br.sx - tl.sx);
        const slabH = Math.max(160 * zoom, br.sy - tl.sy);
        const slabThickness = 14 * zoom * modeMorph;

        nextTerritoryBoxes.push({
          case_id: bnd.info.case_id,
          rel_path: bnd.info.rel_path,
          title: bnd.info.title,
          x: slabX,
          y: slabY,
          w: slabW,
          h: slabH,
        });

        const isActiveDoc = bnd.info.rel_path === SNAP.active_file_path;

        // 3D Ground Shadow & Extruded Slab Side Walls when modeMorph > 0.05
        if (slabThickness > 0.8) {
          ctx!.save();
          ctx!.shadowColor = "rgba(0, 0, 0, 0.72)";
          ctx!.shadowBlur = 24 * zoom;
          ctx!.shadowOffsetY = 12 * zoom;
          ctx!.fillStyle = "rgba(9, 9, 12, 0.9)";
          drawRoundedRect(ctx!, slabX, slabY, slabW, slabH, 10 * zoom);
          ctx!.fill();
          ctx!.restore();

          // 3D Front Bevel Wall
          const wallGrad = ctx!.createLinearGradient(
            slabX,
            slabY + slabH,
            slabX,
            slabY + slabH + slabThickness,
          );
          wallGrad.addColorStop(
            0,
            isActiveDoc ? "rgba(30, 32, 48, 0.96)" : "rgba(20, 20, 28, 0.95)",
          );
          wallGrad.addColorStop(1, "rgba(9, 9, 13, 0.98)");
          ctx!.fillStyle = wallGrad;
          ctx!.beginPath();
          ctx!.moveTo(slabX + 6 * zoom, slabY + slabH);
          ctx!.lineTo(slabX + slabW - 6 * zoom, slabY + slabH);
          ctx!.lineTo(slabX + slabW - 2 * zoom, slabY + slabH + slabThickness);
          ctx!.lineTo(slabX + 2 * zoom, slabY + slabH + slabThickness);
          ctx!.closePath();
          ctx!.fill();
          ctx!.strokeStyle = isActiveDoc
            ? "rgba(99, 102, 241, 0.32)"
            : "rgba(255, 255, 255, 0.06)";
          ctx!.lineWidth = 1;
          ctx!.stroke();
        }

        // Territory Top Surface Plate
        const topGrad = ctx!.createLinearGradient(slabX, slabY, slabX, slabY + slabH);
        if (bnd.info.kind === "principle") {
          topGrad.addColorStop(0, "rgba(28, 22, 16, 0.84)");
          topGrad.addColorStop(1, "rgba(15, 13, 12, 0.88)");
        } else if (isActiveDoc) {
          topGrad.addColorStop(0, "rgba(22, 24, 36, 0.86)");
          topGrad.addColorStop(1, "rgba(13, 14, 21, 0.9)");
        } else {
          topGrad.addColorStop(0, "rgba(17, 17, 23, 0.78)");
          topGrad.addColorStop(1, "rgba(11, 11, 15, 0.84)");
        }

        ctx!.fillStyle = topGrad;
        drawRoundedRect(ctx!, slabX, slabY, slabW, slabH, 10 * zoom);
        ctx!.fill();

        ctx!.strokeStyle =
          bnd.info.kind === "principle"
            ? "rgba(245, 158, 11, 0.32)"
            : isActiveDoc
              ? "rgba(99, 102, 241, 0.48)"
              : "rgba(255, 255, 255, 0.08)";
        ctx!.lineWidth = isActiveDoc ? 1.5 : 1;
        ctx!.stroke();

        // Subtle inner engineering grid lines on 3D slab deck
        if (modeMorph > 0.2) {
          ctx!.strokeStyle = `rgba(255, 255, 255, ${0.025 * modeMorph})`;
          ctx!.lineWidth = 1;
          const step = 48 * zoom;
          for (let lx = slabX + step; lx < slabX + slabW - 10; lx += step) {
            ctx!.beginPath();
            ctx!.moveTo(lx, slabY + 34 * zoom);
            ctx!.lineTo(lx, slabY + slabH - 6 * zoom);
            ctx!.stroke();
          }
        }

        // Territory Header Bar
        ctx!.fillStyle =
          bnd.info.kind === "principle"
            ? "rgba(245, 158, 11, 0.14)"
            : isActiveDoc
              ? "rgba(99, 102, 241, 0.16)"
              : "rgba(255, 255, 255, 0.04)";
        drawRoundedRect(
          ctx!,
          slabX + 10 * zoom,
          slabY + 8 * zoom,
          slabW - 20 * zoom,
          26 * zoom,
          6 * zoom,
        );
        ctx!.fill();

        // Territory Kind Pill & Title
        const badgeColor = bnd.info.kind === "principle" ? "#FBBF24" : "#818CF8";
        ctx!.fillStyle = badgeColor;
        ctx!.font = `600 ${Math.max(9, Math.round(10 * zoom))}px "JetBrains Mono", monospace`;
        const kindTag = bnd.info.kind === "principle" ? "PRINCIPLES" : "CASE TERRITORY";
        ctx!.fillText(kindTag, slabX + 18 * zoom, slabY + 24.5 * zoom);

        ctx!.fillStyle = "#F4F4F6";
        ctx!.font = `600 ${Math.max(10, Math.round(12 * zoom))}px -apple-system, "Inter", "PingFang SC", sans-serif`;
        ctx!.fillText(bnd.info.title, slabX + 114 * zoom, slabY + 24.5 * zoom);

        ctx!.fillStyle = "#71717A";
        ctx!.font = `500 ${Math.max(9, Math.round(10 * zoom))}px "JetBrains Mono", monospace`;
        ctx!.fillText(
          `${bnd.info.rel_path} · ${bnd.nodeCount} nodes`,
          slabX + slabW - 185 * zoom,
          slabY + 24.5 * zoom,
        );
      }
      renderedTerritoryHitBoxes = nextTerritoryBoxes;

      // ── Layer 2: In 3D Mode, Render Pedestal Floor Drop Shadows, Socket Rings & Vertical Laser Stems ──
      if (modeMorph > 0.05) {
        for (const [, item] of nodeCoords.entries()) {
          if (
            item.node.branch_id === "main" &&
            nodeCoords.has(`${item.node.node_id.replace(/^#/, "")}::main`)
          ) {
            continue;
          }
          ctx!.save();
          ctx!.globalAlpha = (item.inSpotlight ? 1.0 : 0.25) * modeMorph;

          const accent = statusAccentColor(item.effectiveStatus, item.node.branch_id);

          // Floor Drop Shadow on Territory Slab
          ctx!.fillStyle = "rgba(0, 0, 0, 0.52)";
          ctx!.beginPath();
          ctx!.ellipse(
            item.floorSx,
            item.floorSy + 12 * zoom,
            92 * zoom,
            24 * zoom,
            0,
            0,
            Math.PI * 2,
          );
          ctx!.fill();

          // Glowing 3D Floor Socket Ring
          ctx!.strokeStyle = accent;
          ctx!.lineWidth = 1.4;
          ctx!.beginPath();
          ctx!.ellipse(item.floorSx, item.floorSy, 11 * zoom, 5 * zoom, 0, 0, Math.PI * 2);
          ctx!.stroke();

          // Vertical Laser Anchor Stem connecting Slab Floor (wz=0) to 3D Node Block (wz)
          const stemGrad = ctx!.createLinearGradient(
            item.floorSx,
            item.floorSy,
            item.sx,
            item.sy,
          );
          stemGrad.addColorStop(0, accent);
          stemGrad.addColorStop(1, "rgba(255,255,255,0.85)");
          ctx!.strokeStyle = stemGrad;
          ctx!.lineWidth = 2.0 * zoom;
          ctx!.beginPath();
          ctx!.moveTo(item.floorSx, item.floorSy);
          ctx!.lineTo(item.sx, item.sy + 32 * zoom);
          ctx!.stroke();

          ctx!.restore();
        }
      }

      // ── Layer 3: Render High-Fidelity 2D/3D Causal Chains (Floor Shadows + 3D Arched Energy Conduits + Comets) ──
      for (const e of SNAP.scene.edges) {
        const sClean = e.source_id.replace(/^#/, "");
        const tClean = e.target_id.replace(/^#/, "");
        const s = nodeCoords.get(`${sClean}::${e.branch_id}`) ?? nodeCoords.get(sClean);
        const t = nodeCoords.get(`${tClean}::${e.branch_id}`) ?? nodeCoords.get(tClean);
        if (!s || !t) continue;

        const isNeg = e.polarity === "negative";
        const isWhatIf = e.branch_id !== "main";
        const isCrossDoc = s.node.case_id !== t.node.case_id;
        const chainInSpotlight =
          !spotlightSet || (spotlightSet.has(sClean) && spotlightSet.has(tClean));

        const primaryColor = isNeg
          ? "#F43F5E"
          : isWhatIf
            ? "#38BDF8"
            : isCrossDoc
              ? "#F59E0B"
              : "#818CF8";
        const secondaryColor = isNeg
          ? "#FB7185"
          : isWhatIf
            ? "#7DD3FC"
            : isCrossDoc
              ? "#38BDF8"
              : "#34D399";

        ctx!.save();
        ctx!.globalAlpha = chainInSpotlight ? 1.0 : 0.16;

        // Calculate 3D Arch Control Points:
        // In 2D mode (modeMorph=0), smooth S-curve in the XY plane.
        // In 3D mode (modeMorph=1), high-arch catenary suspension conduit vaulting upward in Z!
        const dist = Math.hypot(t.sx - s.sx, t.sy - s.sy);
        const archLift =
          (isCrossDoc ? 92 : isNeg ? 76 : 54) * zoom * modeMorph +
          Math.min(45 * zoom, dist * 0.12) * modeMorph;

        const c1x = s.sx + (t.sx - s.sx) * 0.32;
        const c1y = s.sy + (t.sy - s.sy) * 0.15 - archLift;
        const c2x = s.sx + (t.sx - s.sx) * 0.68;
        const c2y = t.sy - (t.sy - s.sy) * 0.15 - archLift;

        // 3A. In 3D Mode, Cast Curved Conduit Shadow onto Territory Floor
        if (modeMorph > 0.15) {
          ctx!.save();
          ctx!.strokeStyle = "rgba(0, 0, 0, 0.38)";
          ctx!.lineWidth = 4 * zoom;
          ctx!.beginPath();
          ctx!.moveTo(s.floorSx, s.floorSy);
          ctx!.bezierCurveTo(
            s.floorSx + (t.floorSx - s.floorSx) * 0.35,
            s.floorSy,
            s.floorSx + (t.floorSx - s.floorSx) * 0.65,
            t.floorSy,
            t.floorSx,
            t.floorSy,
          );
          ctx!.stroke();
          ctx!.restore();
        }

        // 3B. Pass 1: Outer Atmospheric Bloom Halo
        ctx!.save();
        ctx!.strokeStyle = primaryColor;
        ctx!.globalAlpha = (chainInSpotlight ? 0.22 : 0.04) * (0.6 + 0.4 * modeMorph);
        ctx!.lineWidth = (isCrossDoc ? 11 : 8.5) * zoom;
        ctx!.lineCap = "round";
        ctx!.beginPath();
        ctx!.moveTo(s.sx, s.sy);
        ctx!.bezierCurveTo(c1x, c1y, c2x, c2y, t.sx, t.sy);
        ctx!.stroke();
        ctx!.restore();

        // 3C. Pass 2: Main Gradient Conduit Tube
        const tubeGrad = ctx!.createLinearGradient(s.sx, s.sy, t.sx, t.sy);
        tubeGrad.addColorStop(0, primaryColor);
        tubeGrad.addColorStop(1, secondaryColor);
        ctx!.strokeStyle = tubeGrad;
        ctx!.lineWidth = (chainInSpotlight ? 3.0 : 1.8) * zoom;
        if (isNeg) {
          ctx!.setLineDash([7 * zoom, 5 * zoom]);
        } else {
          ctx!.setLineDash([]);
        }
        ctx!.beginPath();
        ctx!.moveTo(s.sx, s.sy);
        ctx!.bezierCurveTo(c1x, c1y, c2x, c2y, t.sx, t.sy);
        ctx!.stroke();
        ctx!.setLineDash([]);

        // 3D. Pass 3: Hot Specular Core Filament (gives 3D physical cable/fiber-optic feel)
        if (modeMorph > 0.2 && chainInSpotlight) {
          ctx!.strokeStyle = isNeg ? "#FFE4E6" : "#EEF2FF";
          ctx!.globalAlpha = 0.65 * modeMorph;
          ctx!.lineWidth = 1.0 * zoom;
          ctx!.beginPath();
          ctx!.moveTo(s.sx, s.sy);
          ctx!.bezierCurveTo(c1x, c1y, c2x, c2y, t.sx, t.sy);
          ctx!.stroke();
          ctx!.globalAlpha = chainInSpotlight ? 1.0 : 0.16;
        }

        // 3E. 3D Emitter & Receiver Socket Rings at Pedestal Connection Points
        if (modeMorph > 0.25) {
          ctx!.strokeStyle = primaryColor;
          ctx!.lineWidth = 1.3 * zoom;
          ctx!.beginPath();
          ctx!.ellipse(s.sx, s.sy, 7 * zoom, 3.2 * zoom, 0, 0, Math.PI * 2);
          ctx!.stroke();

          ctx!.strokeStyle = secondaryColor;
          ctx!.beginPath();
          ctx!.ellipse(t.sx, t.sy, 7 * zoom, 3.2 * zoom, 0, 0, Math.PI * 2);
          ctx!.stroke();
        }

        // 3F. Directional Arrowhead near Target
        const arrowT = 0.86;
        const ptNear = evalCubicBezier(s.sx, s.sy, c1x, c1y, c2x, c2y, t.sx, t.sy, arrowT);
        const ptTip = evalCubicBezier(s.sx, s.sy, c1x, c1y, c2x, c2y, t.sx, t.sy, 0.91);
        const angle = Math.atan2(ptTip.y - ptNear.y, ptTip.x - ptNear.x);
        const arrowLen = 8.5 * zoom;
        ctx!.fillStyle = secondaryColor;
        ctx!.beginPath();
        ctx!.moveTo(ptTip.x, ptTip.y);
        ctx!.lineTo(
          ptTip.x - arrowLen * Math.cos(angle - Math.PI / 6),
          ptTip.y - arrowLen * Math.sin(angle - Math.PI / 6),
        );
        ctx!.lineTo(
          ptTip.x - arrowLen * Math.cos(angle + Math.PI / 6),
          ptTip.y - arrowLen * Math.sin(angle + Math.PI / 6),
        );
        ctx!.closePath();
        ctx!.fill();

        // 3G. Multi-Comet Energy Pulse Stream along the 3D Arch
        if (chainInSpotlight) {
          const speed = hoveredNodeId || focusedNodeId ? 0.55 : 0.32;
          const cometCount = isCrossDoc ? 2 : 1;
          for (let cIdx = 0; cIdx < cometCount; cIdx++) {
            const basePhase = (animTick * speed + cIdx * 0.5) % 1.0;
            // Draw tapered 5-segment comet tail
            for (let tail = 0; tail < 5; tail++) {
              const tSample = Math.max(0, basePhase - tail * 0.018);
              const p = evalCubicBezier(s.sx, s.sy, c1x, c1y, c2x, c2y, t.sx, t.sy, tSample);
              const radius = (4.2 - tail * 0.65) * zoom;
              ctx!.fillStyle = tail === 0 ? "#FFFFFF" : secondaryColor;
              ctx!.globalAlpha = (1 - tail * 0.18) * 0.95;
              ctx!.beginPath();
              ctx!.arc(p.x, p.y, Math.max(1, radius), 0, Math.PI * 2);
              ctx!.fill();
            }
          }
          ctx!.globalAlpha = 1.0;
        }

        // 3H. Apex Relation Badge (with CROSS-DOC indicator when bridging two `.md` files)
        if (zoom >= 0.62) {
          const mid = evalCubicBezier(s.sx, s.sy, c1x, c1y, c2x, c2y, t.sx, t.sy, 0.5);
          const relText = isCrossDoc
            ? `CROSS-DOC · ${e.relation}`
            : isNeg
              ? `! ${e.relation}`
              : e.relation;
          ctx!.font = `600 ${Math.max(9, Math.round(9.5 * zoom))}px "JetBrains Mono", monospace`;
          const textW = ctx!.measureText(relText).width;
          const pillW = textW + 12 * zoom;
          const pillH = 16 * zoom;

          ctx!.fillStyle = "rgba(9, 9, 13, 0.92)";
          ctx!.strokeStyle = isCrossDoc
            ? "rgba(245, 158, 11, 0.55)"
            : isNeg
              ? "rgba(244, 63, 94, 0.5)"
              : "rgba(129, 140, 248, 0.38)";
          ctx!.lineWidth = 1;
          drawRoundedRect(ctx!, mid.x - pillW / 2, mid.y - pillH / 2, pillW, pillH, 4 * zoom);
          ctx!.fill();
          ctx!.stroke();

          ctx!.fillStyle = isCrossDoc ? "#FCD34D" : isNeg ? "#FDA4AF" : "#C7D2FE";
          ctx!.fillText(relText, mid.x - textW / 2, mid.y + 3.2 * zoom);
        }

        ctx!.restore();
      }

      // ── Layer 4: Render 2D Cards / 3D Extruded Node Pedestals (Sorted Back-to-Front by Y) ──
      const nextHitBoxes: ScreenNodeHitBox[] = [];
      const sortedNodes = Array.from(nodeCoords.entries())
        .filter(
          ([key, item]) =>
            !(
              item.node.branch_id === "main" &&
              key === item.node.node_id.replace(/^#/, "") &&
              nodeCoords.has(`${key}::main`)
            ),
        )
        .sort((a, b) => a[1].sy - b[1].sy);

      for (const [, item] of sortedNodes) {
        const cleanId = item.node.node_id.replace(/^#/, "");
        const isHighlightedEntity =
          SNAP.highlighted_entity && item.node.content.includes(SNAP.highlighted_entity);
        const isCursorFocused = focusedNodeId === cleanId || hoveredNodeId === cleanId;

        const cardW = 232 * zoom;
        const cardH = 92 * zoom;
        const cardX = item.sx - cardW / 2;
        const cardY = item.sy - cardH / 2;

        nextHitBoxes.push({
          node_id: cleanId,
          case_id: item.node.case_id,
          line_number: item.node.line_number,
          x: cardX,
          y: cardY,
          w: cardW,
          h: cardH,
        });

        ctx!.save();
        ctx!.globalAlpha = item.inSpotlight ? 1.0 : 0.24;

        const accentColor = statusAccentColor(item.effectiveStatus, item.node.branch_id);

        // In 3D Mode, draw the 3D Extruded Pedestal Front & Right Walls underneath the Card Face!
        const extrudeDepth = (item.node.layer >= 4 ? 12 : 8) * zoom * modeMorph;
        if (extrudeDepth > 0.6) {
          // 3D Pedestal Front Wall
          const frontGrad = ctx!.createLinearGradient(
            cardX,
            cardY + cardH,
            cardX,
            cardY + cardH + extrudeDepth,
          );
          frontGrad.addColorStop(0, "rgba(28, 29, 42, 0.98)");
          frontGrad.addColorStop(1, "rgba(12, 12, 18, 0.99)");
          ctx!.fillStyle = frontGrad;
          ctx!.beginPath();
          ctx!.moveTo(cardX + 4 * zoom, cardY + cardH);
          ctx!.lineTo(cardX + cardW - 4 * zoom, cardY + cardH);
          ctx!.lineTo(cardX + cardW - 1 * zoom, cardY + cardH + extrudeDepth);
          ctx!.lineTo(cardX + 1 * zoom, cardY + cardH + extrudeDepth);
          ctx!.closePath();
          ctx!.fill();
          ctx!.strokeStyle = accentColor;
          ctx!.lineWidth = 0.8;
          ctx!.stroke();
        }

        // Card Shadow & Spotlight Halo
        ctx!.save();
        ctx!.shadowColor = isCursorFocused ? accentColor : "rgba(0, 0, 0, 0.6)";
        ctx!.shadowBlur = isCursorFocused ? 22 * zoom : 14 * zoom;
        ctx!.shadowOffsetY = 5 * zoom;

        const cardGrad = ctx!.createLinearGradient(cardX, cardY, cardX, cardY + cardH);
        if (isCursorFocused) {
          cardGrad.addColorStop(0, "rgba(31, 32, 48, 0.98)");
          cardGrad.addColorStop(1, "rgba(20, 21, 31, 0.98)");
        } else {
          cardGrad.addColorStop(0, "rgba(23, 23, 31, 0.95)");
          cardGrad.addColorStop(1, "rgba(15, 15, 21, 0.96)");
        }
        ctx!.fillStyle = cardGrad;
        drawRoundedRect(ctx!, cardX, cardY, cardW, cardH, 8 * zoom);
        ctx!.fill();
        ctx!.restore();

        // Card Hairline Border + Top Specular Rim
        ctx!.strokeStyle = isCursorFocused
          ? accentColor
          : isHighlightedEntity
            ? "#38BDF8"
            : "rgba(255, 255, 255, 0.11)";
        ctx!.lineWidth = isCursorFocused || isHighlightedEntity ? 1.8 : 1;
        drawRoundedRect(ctx!, cardX, cardY, cardW, cardH, 8 * zoom);
        ctx!.fill();
        ctx!.stroke();

        // Left Status Accent Bar
        ctx!.fillStyle = accentColor;
        drawRoundedRect(
          ctx!,
          cardX + 1,
          cardY + 6 * zoom,
          3.2 * zoom,
          cardH - 12 * zoom,
          2 * zoom,
        );
        ctx!.fill();

        // Tier 1: Status Beacon + #id + Type Badge + Date
        const padX = cardX + 12 * zoom;
        const row1Y = cardY + 18 * zoom;

        ctx!.fillStyle = accentColor;
        ctx!.beginPath();
        ctx!.arc(padX + 3.5 * zoom, row1Y - 3.5 * zoom, 3.2 * zoom, 0, Math.PI * 2);
        ctx!.fill();

        ctx!.fillStyle = "#F4F4F6";
        ctx!.font = `600 ${Math.max(9, Math.round(11 * zoom))}px "JetBrains Mono", monospace`;
        ctx!.fillText(`#${cleanId}`, padX + 11 * zoom, row1Y);

        const typeLabel = item.node.node_type.toUpperCase();
        ctx!.fillStyle = "#A1A1AA";
        ctx!.font = `500 ${Math.max(8, Math.round(9.5 * zoom))}px "JetBrains Mono", monospace`;
        ctx!.fillText(typeLabel, padX + 58 * zoom, row1Y);

        const dateStr = item.node.event_time ?? "";
        if (dateStr) {
          ctx!.fillStyle = "#71717A";
          ctx!.fillText(dateStr, cardX + cardW - 68 * zoom, row1Y);
        }

        // Tier 2: Two-line CJK Word-Wrapped Content
        const summaryText = item.node.content || `${item.node.node_type} #${cleanId}`;
        ctx!.fillStyle = item.effectiveStatus === "falsified" ? "#71717A" : "#E4E4E7";
        ctx!.font = `400 ${Math.max(9, Math.round(11.2 * zoom))}px -apple-system, BlinkMacSystemFont, "Inter", "PingFang SC", sans-serif`;

        const maxTextW = cardW - 24 * zoom;
        const wrappedLines = wrapCjkText(ctx!, summaryText, maxTextW, 2);
        wrappedLines.forEach((ln, idx) => {
          const ly = cardY + (37 + idx * 15.5) * zoom;
          ctx!.fillText(ln, padX, ly);
          if (item.effectiveStatus === "falsified") {
            const lw = ctx!.measureText(ln).width;
            ctx!.strokeStyle = "rgba(244, 63, 94, 0.7)";
            ctx!.lineWidth = 1;
            ctx!.beginPath();
            ctx!.moveTo(padX, ly - 3.5 * zoom);
            ctx!.lineTo(padX + lw, ly - 3.5 * zoom);
            ctx!.stroke();
          }
        });

        // Tier 3: Footer Divider + Status/Case Badge + Line Jump Link
        const footerY = cardY + cardH - 9 * zoom;
        ctx!.strokeStyle = "rgba(255, 255, 255, 0.05)";
        ctx!.lineWidth = 1;
        ctx!.beginPath();
        ctx!.moveTo(padX, cardY + cardH - 22 * zoom);
        ctx!.lineTo(cardX + cardW - 10 * zoom, cardY + cardH - 22 * zoom);
        ctx!.stroke();

        ctx!.fillStyle = accentColor;
        ctx!.font = `500 ${Math.max(8, Math.round(9.2 * zoom))}px "JetBrains Mono", monospace`;
        const statusBadge =
          item.effectiveStatus === "falsified"
            ? `FALSIFIED @${item.node.invalidated_at ?? ""}`
            : item.effectiveStatus === "stale"
              ? "STALE · TAINTED"
              : item.node.branch_id !== "main"
                ? item.node.branch_id
                : item.node.case_id;
        ctx!.fillText(statusBadge.slice(0, 22), padX, footerY);

        if (item.node.line_number > 0) {
          ctx!.fillStyle = isCursorFocused ? "#A5B4FC" : "#71717A";
          ctx!.fillText(`L${item.node.line_number} ↗`, cardX + cardW - 42 * zoom, footerY);
        }

        ctx!.restore();
      }
      renderedNodeHitBoxes = nextHitBoxes;
    }

    ctx!.restore();
    requestAnimationFrame(renderFrame);
  }

  requestAnimationFrame(renderFrame);
}

function statusAccentColor(status: string, branchId: string): string {
  if (status === "falsified") return "#F43F5E";
  if (status === "stale") return "#F59E0B";
  if (branchId !== "main") return "#38BDF8";
  return "#10B981";
}

function evalCubicBezier(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x3: number,
  y3: number,
  t: number,
): { x: number; y: number } {
  const mt = 1 - t;
  const x =
    mt * mt * mt * x0 + 3 * mt * mt * t * x1 + 3 * mt * t * t * x2 + t * t * t * x3;
  const y =
    mt * mt * mt * y0 + 3 * mt * mt * t * y1 + 3 * mt * t * t * y2 + t * t * t * y3;
  return { x, y };
}

function wrapCjkText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const lines: string[] = [];
  let current = "";
  for (const ch of text) {
    const test = current + ch;
    if (ctx.measureText(test).width > maxWidth && current.length > 0) {
      lines.push(current);
      if (lines.length >= maxLines) {
        const last = lines[lines.length - 1];
        lines[lines.length - 1] = `${last.slice(0, Math.max(1, last.length - 1))}…`;
        return lines;
      }
      current = ch;
    } else {
      current = test;
    }
  }
  if (current) {
    lines.push(current);
  }
  return lines;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function initSplitPaneResizer() {
  const resizer = document.getElementById("split-resizer");
  const workspace = document.getElementById("obsidian-workspace");
  if (!resizer || !workspace) return;

  let isResizing = false;
  resizer.addEventListener("mousedown", (e) => {
    e.preventDefault();
    isResizing = true;
    document.body.style.cursor = "col-resize";
    resizer.classList.add("dragging");
  });

  window.addEventListener("mousemove", (e) => {
    if (!isResizing) return;
    const rect = workspace.getBoundingClientRect();
    const sidebarRight = 40 + 248;
    const available = rect.width - sidebarRight;
    if (available <= 400) return;
    const editorWidth = Math.max(
      320,
      Math.min(available - 340, e.clientX - rect.left - sidebarRight),
    );
    workspace.style.gridTemplateColumns = `40px 248px ${editorWidth}px 5px 1fr`;
  });

  window.addEventListener("mouseup", () => {
    if (isResizing) {
      isResizing = false;
      document.body.style.cursor = "";
      resizer.classList.remove("dragging");
    }
  });
}

window.addEventListener("DOMContentLoaded", () => {
  const cmMount = document.getElementById("cm6-editor-host");
  if (cmMount) {
    initCodeMirrorEditor(cmMount, "# Loading Keystone Project...\n");
  }

  initSplitPaneResizer();

  // 1. Project Switcher & New Project Modal
  const projSelect = document.getElementById("project-select") as HTMLSelectElement | null;
  if (projSelect) {
    projSelect.onchange = async () => {
      const pid = projSelect.value;
      await callIpc("switch_project", { project_id: pid });
      targetPanX = 40;
      targetPanY = 28;
      const proj = SNAP?.projects.find((p) => p.project_id === pid);
      showToast(`Switched Project: ${proj?.name ?? pid}`, "PROJECT");
    };
  }

  const newProjBtn = document.getElementById("new-project-btn");
  const createProjModal = document.getElementById("create-project-modal");
  const closeProjModalBtn = document.getElementById("close-project-modal-btn");
  const createProjForm = document.getElementById("create-project-form") as HTMLFormElement | null;

  if (newProjBtn && createProjModal) {
    newProjBtn.onclick = () => {
      createProjModal.classList.add("open");
      const nameInput = document.getElementById("new-proj-name") as HTMLInputElement | null;
      nameInput?.focus();
    };
  }
  if (closeProjModalBtn && createProjModal) {
    closeProjModalBtn.onclick = () => createProjModal.classList.remove("open");
  }
  if (createProjForm && createProjModal) {
    createProjForm.onsubmit = async (ev) => {
      ev.preventDefault();
      const idInput = document.getElementById("new-proj-id") as HTMLInputElement | null;
      const nameInput = document.getElementById("new-proj-name") as HTMLInputElement | null;
      const modeSelect = document.getElementById("new-proj-mode") as HTMLSelectElement | null;
      const descInput = document.getElementById("new-proj-desc") as HTMLInputElement | null;

      const project_id = idInput?.value.trim() || `proj-${Date.now()}`;
      const name = nameInput?.value.trim() || "New Keystone Project";
      const mode = modeSelect?.value || "decision_os";
      const description =
        descInput?.value.trim() || "Multi-document bi-temporal causal project";

      createProjModal.classList.remove("open");
      await callIpc("create_project", { project_id, name, mode, description });
      targetPanX = 40;
      targetPanY = 28;
      showToast(`Created & opened project "${name}"`, "NEW PROJECT");
    };
  }

  // 2. Canvas Scope Switcher (Whole Project Panorama vs Single Active File) & Project Overview Drawer
  const scopeProjBtn = document.getElementById("scope-btn-project");
  const scopeFileBtn = document.getElementById("scope-btn-file");
  if (scopeProjBtn) {
    scopeProjBtn.onclick = () => {
      canvasScope = "project";
      targetPanX = 40;
      targetPanY = 28;
      syncWorkspaceUi();
      showToast("Viewing All Project Documents & Cross-Doc Chains", "PANORAMA");
    };
  }
  if (scopeFileBtn) {
    scopeFileBtn.onclick = () => {
      canvasScope = "file";
      targetPanX = 40;
      targetPanY = 28;
      syncWorkspaceUi();
      showToast(`Focused on ${SNAP?.active_file_path ?? "current document"}`, "SINGLE DOC");
    };
  }

  const overviewBtn = document.getElementById("toggle-project-overview-btn");
  if (overviewBtn) {
    overviewBtn.onclick = () => {
      showProjectOverviewDrawer = !showProjectOverviewDrawer;
      overviewBtn.classList.toggle("active", showProjectOverviewDrawer);
      renderProjectOverviewDrawer();
    };
  }

  // 3. 2D Layered Board vs 3D Diorama Engine Switcher
  const btn2d = document.getElementById("dim-btn-2d");
  const btn3d = document.getElementById("dim-btn-3d");
  if (btn2d) {
    btn2d.onclick = () => {
      activeViewMode = "2d";
      void callIpc("set_viewport_dimension", { dimension: "2.5d" });
      syncWorkspaceUi();
      showToast("Switched to 2D Layered Causal Board", "2D BOARD");
    };
  }
  if (btn3d) {
    btn3d.onclick = () => {
      activeViewMode = "3d";
      void callIpc("set_viewport_dimension", { dimension: "3d" });
      syncWorkspaceUi();
      showToast("Switched to Fixed-Perspective 3D Diorama Engine", "3D ENGINE");
    };
  }

  // 4. YAML Toggle, Fit View, Branch, Theme, Undo, New Case, Cmd+K, Scrubber
  const toggleYamlBtn = document.getElementById("toggle-raw-yaml-btn");
  if (toggleYamlBtn) {
    toggleYamlBtn.onclick = () => {
      showRawYamlDrawer = !showRawYamlDrawer;
      toggleYamlBtn.classList.toggle("active", showRawYamlDrawer);
      const yamlPre = document.getElementById("obs-raw-yaml-pre");
      if (yamlPre) {
        yamlPre.style.display = showRawYamlDrawer ? "block" : "none";
      }
    };
  }

  const fitViewBtn = document.getElementById("canvas-fit-btn");
  if (fitViewBtn) {
    fitViewBtn.onclick = () => {
      targetPanX = 40;
      targetPanY = 28;
      targetZoom = 0.92;
      const zoomLabel = document.getElementById("canvas-zoom-label");
      if (zoomLabel) zoomLabel.textContent = "92%";
      showToast("Camera reset to Project Panorama", "CAMERA");
    };
  }

  const branchSelect = document.getElementById("branch-select") as HTMLSelectElement | null;
  if (branchSelect) {
    branchSelect.onchange = () => {
      void callIpc("set_active_branch", {
        branch_id: branchSelect.value,
        compare_with_main: true,
      });
      showToast(`Branch: ${branchSelect.value}`, "BRANCH");
    };
  }

  const themeSelect = document.getElementById("theme-select") as HTMLSelectElement | null;
  if (themeSelect) {
    themeSelect.onchange = () => {
      void callIpc("set_visual_theme", { theme_id: themeSelect.value });
      showToast(`Theme: ${themeSelect.value}`, "THEME");
    };
  }

  const undoBtn = document.getElementById("top-undo-btn");
  if (undoBtn) {
    undoBtn.onclick = async () => {
      await callIpc("undo_last_mutation", {});
      showToast("Undid last mutation", "UNDO");
    };
  }

  const newCaseBtn = document.getElementById("new-case-btn");
  if (newCaseBtn) {
    newCaseBtn.onclick = async () => {
      const slug = window.prompt("New Case ID (e.g. 2026-q4-strategy):", "2026-q4-strategy");
      if (!slug) return;
      const title = window.prompt("Case Title:", "2026 Q4 核心战略推演") || slug;
      await callIpc("create_markdown_file", { case_id: slug, title });
      showToast(`Created cases/${slug}.md in project`, "NEW DOC");
    };
  }

  const openCmdKBtn = document.getElementById("open-cmdk-btn");
  if (openCmdKBtn) {
    openCmdKBtn.onclick = () => openInlineCmdKModal();
  }
  const closeCmdKBtn = document.getElementById("close-cmdk-btn");
  if (closeCmdKBtn) {
    closeCmdKBtn.onclick = () => closeInlineCmdKModal();
  }
  const cmdKForm = document.getElementById("inline-cmdk-form") as HTMLFormElement | null;
  if (cmdKForm) {
    cmdKForm.onsubmit = async (ev) => {
      ev.preventDefault();
      const input = document.getElementById("inline-cmdk-input") as HTMLInputElement | null;
      if (!input || !input.value.trim()) return;
      const text = input.value.trim();
      input.value = "";
      closeInlineCmdKModal();
      setSaveStatus("Structuring & weaving into .md...");
      await callIpc("submit_cmd_k_dump", { raw_text: text });
      setSaveStatus("Node woven into .md");
      showToast("AI node woven into Markdown & 3D Diorama", "AI WEAVE");
    };
  }

  const scrubber = document.getElementById("time-scrubber-input") as HTMLInputElement | null;
  const scrubberLabel = document.getElementById("time-scrubber-label");
  if (scrubber) {
    scrubber.oninput = () => {
      const idx = Number(scrubber.value);
      const pt = SCRUB_TIMELINE_POINTS[idx];
      if (scrubberLabel) {
        scrubberLabel.textContent = pt?.date ?? "LIVE (Now)";
      }
      void callIpc("set_scrubber_timestamp", { timestamp: pt?.date ?? null });
    };
  }

  window.addEventListener("keydown", (ev) => {
    if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "k") {
      ev.preventDefault();
      openInlineCmdKModal();
    } else if (ev.key === "Escape") {
      closeInlineCmdKModal();
      createProjModal?.classList.remove("open");
    }
  });

  startDioramaAndBoardLoop();
  void callIpc("snapshot_state", {});
  setInterval(() => {
    if (!saveDebounceTimer) {
      void callIpc("snapshot_state", {});
    }
  }, 2000);
});
