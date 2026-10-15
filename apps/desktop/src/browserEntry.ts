import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { EditorView, highlightActiveLine, keymap, lineNumbers } from "@codemirror/view";
import {
  createKeystoneLivePreviewExtension,
  highlightNewlyWovenLinesEffect,
  newlyWovenLinesField,
  setLivePreviewEffect,
} from "./codemirrorKeystonePlugin.ts";
import {
  reassembleMarkdownFrontmatterAndBody,
  splitMarkdownFrontmatterAndBody,
} from "./frontmatterParser.ts";
import { Icons } from "./icons.ts";

interface NodeLayoutItem {
  node_id: string;
  branch_id: string;
  case_id: string;
  track: string;
  layer: number;
  node_type: string;
  status: string;
  event_time: string | null;
  recorded_at: string;
  invalidated_at: string | null;
  content: string;
  line_number: number;
  pos_2d: { x: number; y: number; z: number };
  pos_2_5d: { x: number; y: number; z: number };
  pos_3d: { x: number; y: number; z: number };
}

interface EdgeLayoutItem {
  source_id: string;
  target_id: string;
  branch_id: string;
  polarity: string;
  relation: string;
}

interface RuntimeSnapshot {
  active_dimension: "2d" | "2.5d" | "3d";
  active_theme_id: string;
  active_branch_id: string;
  show_what_if_overlay: boolean;
  scrubber_timestamp: string | null;
  highlighted_entity: string | null;
  active_file_path: string;
  active_file_content: string;
  vault_files: Array<{ rel_path: string; id: string; title: string; kind: string }>;
  entity_names: string[];
  overview: {
    recent_mutations: Array<{
      mutation_id: string;
      case_id: string;
      source_channel: string;
      summary: string;
      created_at: string;
    }>;
  };
  latest_frame: {
    frame_time_micros: number;
    node_count: number;
    edge_count: number;
    max_anchor_drift_error: number;
    active_visible_nodes_at_scrubber: number;
    restored_falsified_nodes_at_scrubber: number;
  };
  scene: {
    nodes: NodeLayoutItem[];
    edges: EdgeLayoutItem[];
    entity_ribbons: Record<string, { entity_name: string; node_ids: string[] }>;
  };
}

const SCRUB_TIMELINE_POINTS: Array<{ date: string | null; shortLabel: string }> = [
  { date: "2026-06-17", shortLabel: "06-17" },
  { date: "2026-06-18", shortLabel: "06-18" },
  { date: "2026-06-19", shortLabel: "06-19" },
  { date: "2026-06-20", shortLabel: "06-20" },
  { date: "2026-06-25", shortLabel: "06-25" },
  { date: "2026-06-26", shortLabel: "06-26" },
  { date: null, shortLabel: "LIVE" },
];

let SNAP: RuntimeSnapshot | null = null;
let editorView: EditorView | null = null;
let currentEditorFilePath = "";
let currentRawFrontmatterBlock = "";
let currentFrontmatterLineCount = 0;
let lastLoadedFullContent = "";
let isApplyingRemoteDoc = false;
let livePreviewEnabled = true;
let showRawYamlDrawer = false;
let saveDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let focusedNodeId: string | null = null;
let hoveredNodeId: string | null = null;

// Heptabase Whiteboard camera state
let panX = 30;
let panY = 20;
let zoom = 1.0;
let isDraggingGraph = false;
let dragStartX = 0;
let dragStartY = 0;
let renderedNodeBoxes: Array<{
  node: NodeLayoutItem;
  x: number;
  y: number;
  w: number;
  h: number;
}> = [];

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
    } else if (kind === "node_id") {
      focusedNodeId = raw.replace(/^#/, "");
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

function jumpEditorToFileLine(fileLineNumber: number, highlightBreathing = false) {
  if (!editorView) return;
  const bodyLine = Math.max(1, fileLineNumber - currentFrontmatterLineCount);
  const clampedLine = Math.min(bodyLine, editorView.state.doc.lines);
  const line = editorView.state.doc.line(clampedLine);
  editorView.dispatch({
    selection: { anchor: line.from },
    effects: [
      EditorView.scrollIntoView(line.from, { y: "center" }),
      ...(highlightBreathing ? [highlightNewlyWovenLinesEffect.of([clampedLine])] : []),
    ],
  });
  editorView.focus();
}

function openInlineCmdKModal() {
  const modal = document.getElementById("inline-cmdk-modal");
  const input = document.getElementById("inline-cmdk-input") as HTMLInputElement | null;
  if (!modal || !input) return;
  modal.classList.add("open");
  input.focus();
  input.select();
}

function closeInlineCmdKModal() {
  const modal = document.getElementById("inline-cmdk-modal");
  if (modal) modal.classList.remove("open");
}

function renderObsidianPropertiesHeader(rawMarkdown: string) {
  const parsed = splitMarkdownFrontmatterAndBody(rawMarkdown);
  currentRawFrontmatterBlock = parsed.rawFrontmatterBlock;
  currentFrontmatterLineCount = parsed.frontmatterLineCount;

  const titleEl = document.getElementById("obs-doc-title");
  if (titleEl) {
    titleEl.textContent = parsed.title;
  }

  const gridEl = document.getElementById("obs-properties-grid");
  if (gridEl) {
    const entries = Object.entries(parsed.properties).filter(([k]) => k !== "title");
    gridEl.innerHTML = entries
      .map(([key, val]) => {
        let renderedVal = "";
        if (Array.isArray(val)) {
          renderedVal = val.map((t) => `<span class="prop-pill">${t}</span>`).join("");
        } else if (key === "status") {
          const isAct = val === "active";
          renderedVal = `<span class="prop-status-badge ${isAct ? "active" : ""}"><span class="status-dot"></span>${val}</span>`;
        } else if (key === "mode" || key === "track" || key === "case_id" || key === "principles_set") {
          renderedVal = `<span class="prop-mono">${val}</span>`;
        } else {
          renderedVal = `<span class="prop-text">${val}</span>`;
        }
        return `<div class="obs-prop-row">
          <div class="obs-prop-key">${key}</div>
          <div class="obs-prop-val">${renderedVal}</div>
        </div>`;
      })
      .join("");
  }

  const yamlPre = document.getElementById("obs-raw-yaml-pre");
  if (yamlPre) {
    yamlPre.textContent = parsed.rawFrontmatterBlock.trim();
    yamlPre.style.display = showRawYamlDrawer ? "block" : "none";
  }

  return parsed;
}

function syncWorkspaceUi() {
  if (!SNAP) return;

  document.documentElement.dataset.theme = SNAP.active_theme_id;

  // 1. Left Sidebar: Vault File Tree (Zero Emojis — Pure SVG Icons)
  const fileListEl = document.getElementById("vault-file-list");
  if (fileListEl) {
    fileListEl.innerHTML = SNAP.vault_files
      .map((f) => {
        const active = f.rel_path === SNAP?.active_file_path ? "active" : "";
        const svgIcon = f.kind === "principle" ? Icons.scale : Icons.fileText;
        return `<li class="tree-item ${active}" data-rel-path="${f.rel_path}">
          <span class="tree-icon">${svgIcon}</span>
          <div class="tree-label">
            <div class="tree-title">${f.title}</div>
            <div class="tree-path">${f.rel_path}</div>
          </div>
        </li>`;
      })
      .join("");

    fileListEl.querySelectorAll<HTMLLIElement>(".tree-item").forEach((li) => {
      li.onclick = () => {
        const rp = li.dataset.relPath;
        if (rp) void callIpc("open_markdown_file", { rel_path: rp });
      };
    });
  }

  // 2. Left Sidebar: @Entity Threads Filter
  const entityPillsEl = document.getElementById("sidebar-entity-list");
  if (entityPillsEl) {
    entityPillsEl.innerHTML = [
      `<button class="entity-chip ${!SNAP.highlighted_entity ? "active" : ""}" data-entity="">All Entities</button>`,
      ...SNAP.entity_names.map((name) => {
        const active = SNAP?.highlighted_entity === name ? "active" : "";
        return `<button class="entity-chip ${active}" data-entity="${name}">@${name}</button>`;
      }),
    ].join("");
    entityPillsEl.querySelectorAll<HTMLButtonElement>(".entity-chip").forEach((btn) => {
      btn.onclick = () => {
        const ent = btn.dataset.entity || null;
        void callIpc("highlight_entity_thread", { entity_name: ent });
      };
    });
  }

  // 3. Left Sidebar: Mutation Log & One-Click Undo
  const mutListEl = document.getElementById("sidebar-mutation-list");
  if (mutListEl) {
    const muts = SNAP.overview?.recent_mutations ?? [];
    mutListEl.innerHTML = muts.length
      ? muts
          .slice(0, 6)
          .map(
            (m) => `<li class="mutation-card">
              <div class="mut-summary">${m.summary}</div>
              <div class="mut-meta">
                <span>${m.source_channel} · ${m.case_id}</span>
                <button class="mut-undo-btn" data-mut="${m.mutation_id}">${Icons.undo} Undo</button>
              </div>
            </li>`,
          )
          .join("")
      : `<li class="mut-empty">No recent mutations</li>`;

    mutListEl.querySelectorAll<HTMLButtonElement>(".mut-undo-btn").forEach((btn) => {
      btn.onclick = () => {
        void callIpc("undo_last_mutation", { mutation_id: btn.dataset.mut });
      };
    });
  }

  // 4. Center Pane: Obsidian 1.5+ Properties + CodeMirror 6 Body
  const activeTabTitle = document.getElementById("active-tab-filename");
  if (activeTabTitle) {
    activeTabTitle.textContent = SNAP.active_file_path;
  }

  const parsedDoc = renderObsidianPropertiesHeader(SNAP.active_file_content);

  const mountEl = document.getElementById("cm6-editor-host");
  if (mountEl && !editorView) {
    currentEditorFilePath = SNAP.active_file_path;
    lastLoadedFullContent = SNAP.active_file_content;
    initCodeMirrorEditor(mountEl, parsedDoc.bodyMarkdown);
  } else if (editorView) {
    const fileSwitched = currentEditorFilePath !== SNAP.active_file_path;
    const remoteChanged = SNAP.active_file_content !== lastLoadedFullContent;
    if (fileSwitched || (remoteChanged && !saveDebounceTimer)) {
      const oldLineCount = editorView.state.doc.lines;
      currentEditorFilePath = SNAP.active_file_path;
      lastLoadedFullContent = SNAP.active_file_content;
      isApplyingRemoteDoc = true;
      editorView.dispatch({
        changes: {
          from: 0,
          to: editorView.state.doc.length,
          insert: parsedDoc.bodyMarkdown,
        },
      });
      const newLineCount = editorView.state.doc.lines;
      if (!fileSwitched && newLineCount > oldLineCount) {
        const addedLines: number[] = [];
        for (let l = oldLineCount + 1; l <= newLineCount; l++) {
          addedLines.push(l);
        }
        editorView.dispatch({
          effects: [
            highlightNewlyWovenLinesEffect.of(addedLines),
            EditorView.scrollIntoView(editorView.state.doc.line(newLineCount).from, {
              y: "center",
            }),
          ],
        });
      }
      isApplyingRemoteDoc = false;
    }
  }

  // 5. Right Pane: Dimension Switcher, Telemetry, & Aeon Timeline Ruler
  (["2d", "2.5d", "3d"] as const).forEach((dim) => {
    const btn = document.getElementById(`dim-btn-${dim}`);
    if (btn) {
      btn.classList.toggle("active", SNAP?.active_dimension === dim);
    }
  });

  const themeSelect = document.getElementById("theme-select") as HTMLSelectElement | null;
  if (themeSelect && themeSelect.value !== SNAP.active_theme_id) {
    themeSelect.value = SNAP.active_theme_id;
  }

  const telemetryEl = document.getElementById("wgpu-telemetry-bar");
  if (telemetryEl) {
    const f = SNAP.latest_frame;
    telemetryEl.innerHTML =
      `<span class="tel-badge"><span class="tel-dot"></span>wgpu ${(f.frame_time_micros / 1000).toFixed(2)}ms</span>` +
      `<span>${f.active_visible_nodes_at_scrubber}/${f.node_count} nodes</span>` +
      `<span>${f.edge_count} edges</span>` +
      (f.restored_falsified_nodes_at_scrubber > 0
        ? `<span class="restored-pill">Restored @ ${SNAP.scrubber_timestamp}: +${f.restored_falsified_nodes_at_scrubber}</span>`
        : "");
  }

  renderAeonTimelineRuler();
}

function renderAeonTimelineRuler() {
  const rulerEl = document.getElementById("aeon-timeline-ticks");
  if (!rulerEl || !SNAP) return;

  const nodes = SNAP.scene?.nodes ?? [];
  const activeScrub = SNAP.scrubber_timestamp;

  rulerEl.innerHTML = SCRUB_TIMELINE_POINTS.map((pt, idx) => {
    const isSelected = pt.date === activeScrub;
    const countOnDate = pt.date
      ? nodes.filter((n) => (n.event_time ?? n.recorded_at) === pt.date).length
      : nodes.length;
    const pipsHtml =
      pt.date && countOnDate > 0
        ? `<div class="aeon-tick-pips">${Array.from({ length: Math.min(4, countOnDate) })
            .map(() => `<span class="aeon-pip"></span>`)
            .join("")}</div>`
        : `<div class="aeon-tick-pips"><span class="aeon-pip live"></span></div>`;

    return `<button class="aeon-tick ${isSelected ? "active" : ""}" data-idx="${idx}">
      ${pipsHtml}
      <div class="aeon-tick-line"></div>
      <span class="aeon-tick-label">${pt.shortLabel}</span>
    </button>`;
  }).join("");

  rulerEl.querySelectorAll<HTMLButtonElement>(".aeon-tick").forEach((btn) => {
    btn.onclick = () => {
      const idx = Number(btn.dataset.idx ?? 6);
      const pt = SCRUB_TIMELINE_POINTS[idx];
      const slider = document.getElementById("time-scrubber-input") as HTMLInputElement | null;
      if (slider) slider.value = String(idx);
      const label = document.getElementById("time-scrubber-label");
      if (label) label.textContent = pt?.date ?? "LIVE";
      void callIpc("set_scrubber_timestamp", { timestamp: pt?.date ?? null });
    };
  });
}

function projectNodePosition(
  node: NodeLayoutItem,
  dim: "2d" | "2.5d" | "3d",
  width: number,
  height: number,
): [number, number] {
  const p = dim === "2d" ? node.pos_2d : dim === "3d" ? node.pos_3d : node.pos_2_5d;
  const rawX = (p.x - 14) * 14.2 * zoom + panX;
  const rawY =
    (dim === "2d" ? (p.y - 6) * 11.5 : (p.y - 5) * 10.5 - p.z * 9.5) * zoom + panY;
  return [width * 0.22 + rawX, height * 0.46 + rawY];
}

function wrapCanvasText(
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
  if (current) lines.push(current);
  return lines;
}

function drawArrowhead(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angleRadians: number,
  size: number,
  color: string,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angleRadians);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(-size, -size * 0.55);
  ctx.lineTo(-size * 0.8, 0);
  ctx.lineTo(-size, size * 0.55);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function startHeptabaseWhiteboardLoop() {
  const canvas = document.getElementById("bitemporal-graph-canvas") as HTMLCanvasElement | null;
  if (!canvas) return;

  canvas.addEventListener("mousedown", (e) => {
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    for (let i = renderedNodeBoxes.length - 1; i >= 0; i--) {
      const box = renderedNodeBoxes[i];
      if (mx >= box.x && mx <= box.x + box.w && my >= box.y && my <= box.y + box.h) {
        focusedNodeId = box.node.node_id;
        const isPrinciple = box.node.layer === 5 || box.node.node_type === "principle";
        const targetRelPath = isPrinciple
          ? `principles/${box.node.case_id}.md`
          : `cases/${box.node.case_id}.md`;
        if (SNAP && SNAP.active_file_path !== targetRelPath) {
          void callIpc("open_markdown_file", { rel_path: targetRelPath }).then(() => {
            if (box.node.line_number > 0) {
              jumpEditorToFileLine(box.node.line_number, true);
            }
          });
        } else if (box.node.line_number > 0) {
          jumpEditorToFileLine(box.node.line_number, true);
        }
        return;
      }
    }

    isDraggingGraph = true;
    dragStartX = e.clientX - panX;
    dragStartY = e.clientY - panY;
  });

  canvas.addEventListener("mousemove", (e) => {
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    let foundHover: string | null = null;
    for (let i = renderedNodeBoxes.length - 1; i >= 0; i--) {
      const box = renderedNodeBoxes[i];
      if (mx >= box.x && mx <= box.x + box.w && my >= box.y && my <= box.y + box.h) {
        foundHover = box.node.node_id;
        break;
      }
    }
    hoveredNodeId = foundHover;
    canvas.style.cursor = foundHover ? "pointer" : isDraggingGraph ? "grabbing" : "grab";

    if (isDraggingGraph) {
      panX = e.clientX - dragStartX;
      panY = e.clientY - dragStartY;
    }
  });

  window.addEventListener("mouseup", () => {
    isDraggingGraph = false;
  });

  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.07 : 0.93;
      zoom = Math.min(2.2, Math.max(0.5, zoom * factor));
      const zoomLabel = document.getElementById("canvas-zoom-label");
      if (zoomLabel) zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
    },
    { passive: false },
  );

  const renderFrame = () => {
    const ctx = canvas.getContext("2d");
    if (ctx) {
      const dpr = window.devicePixelRatio || 1;
      const cw = canvas.clientWidth;
      const ch = canvas.clientHeight;
      if (canvas.width !== cw * dpr || canvas.height !== ch * dpr) {
        canvas.width = cw * dpr;
        canvas.height = ch * dpr;
      }
      ctx.save();
      ctx.scale(dpr, dpr);

      const theme = SNAP?.active_theme_id ?? "tva_timeline";
      ctx.fillStyle =
        theme === "blueprint_cad"
          ? "#0A1424"
          : theme === "outer_wilds_stars"
            ? "#080B12"
            : "#09090B";
      ctx.fillRect(0, 0, cw, ch);

      // 1. Heptabase Micro-Dot Matrix Background
      const dotSpacing = Math.max(14, Math.round(22 * zoom));
      const offsetX = ((panX % dotSpacing) + dotSpacing) % dotSpacing;
      const offsetY = ((panY % dotSpacing) + dotSpacing) % dotSpacing;
      ctx.fillStyle =
        theme === "blueprint_cad" ? "rgba(56, 189, 248, 0.14)" : "rgba(255, 255, 255, 0.09)";
      for (let x = offsetX; x < cw; x += dotSpacing) {
        for (let y = offsetY; y < ch; y += dotSpacing) {
          ctx.fillRect(x, y, 1.25, 1.25);
        }
      }

      renderedNodeBoxes = [];

      if (SNAP && SNAP.scene) {
        const dim = SNAP.active_dimension;
        const scrub = SNAP.scrubber_timestamp;
        const highlightedEntity = SNAP.highlighted_entity;
        const entityNodeSet = highlightedEntity
          ? new Set(SNAP.scene.entity_ribbons[highlightedEntity]?.node_ids ?? [])
          : null;

        const scale = Math.min(1.15, Math.max(0.78, zoom));
        const cardW = 208 * scale;
        const cardH = 88 * scale;

        const posMap = new Map<string, [number, number]>();
        for (const n of SNAP.scene.nodes) {
          if (scrub && n.recorded_at > scrub) continue;
          posMap.set(n.node_id, projectNodePosition(n, dim, cw, ch));
        }

        // 2. Highlighted @Entity Thread Ribbon (Soft Glow Track)
        if (highlightedEntity && SNAP.scene.entity_ribbons[highlightedEntity]) {
          const ids = SNAP.scene.entity_ribbons[highlightedEntity].node_ids;
          ctx.save();
          ctx.strokeStyle = "rgba(99, 102, 241, 0.35)";
          ctx.lineWidth = 10 * scale;
          ctx.lineCap = "round";
          ctx.lineJoin = "round";
          ctx.beginPath();
          let started = false;
          for (const nid of ids) {
            const pt = posMap.get(nid);
            if (!pt) continue;
            if (!started) {
              ctx.moveTo(pt[0], pt[1]);
              started = true;
            } else {
              ctx.lineTo(pt[0], pt[1]);
            }
          }
          ctx.stroke();
          ctx.restore();
        }

        // 3. Polarized Cubic Bézier Edges + Arrowheads + Midpoint Relation Pills
        for (const e of SNAP.scene.edges) {
          const c0 = posMap.get(e.source_id);
          const c3 = posMap.get(e.target_id);
          if (!c0 || !c3) continue;

          const isNeg = e.polarity === "-" || e.polarity === "negative";
          const isWhatIf = e.branch_id !== "main";

          // Connect card ports cleanly
          const dx = c3[0] - c0[0];
          const dy = c3[1] - c0[1];
          const startX = Math.abs(dx) > cardW * 0.6 ? c0[0] + Math.sign(dx) * (cardW * 0.5) : c0[0];
          const startY = Math.abs(dx) > cardW * 0.6 ? c0[1] : c0[1] + Math.sign(dy) * (cardH * 0.5);
          const endX = Math.abs(dx) > cardW * 0.6 ? c3[0] - Math.sign(dx) * (cardW * 0.5) : c3[0];
          const endY = Math.abs(dx) > cardW * 0.6 ? c3[1] : c3[1] - Math.sign(dy) * (cardH * 0.5);

          const cpOffset = Math.max(36, Math.abs(endX - startX) * 0.42);
          const cp1x = startX + (endX >= startX ? cpOffset : -cpOffset);
          const cp1y = startY + (isWhatIf ? -18 * scale : 0);
          const cp2x = endX - (endX >= startX ? cpOffset : -cpOffset);
          const cp2y = endY + (isWhatIf ? -18 * scale : 0);

          const strokeColor = isNeg
            ? "#F43F5E"
            : isWhatIf
              ? "#818CF8"
              : theme === "blueprint_cad"
                ? "#38BDF8"
                : "#71717A";

          ctx.save();
          ctx.beginPath();
          ctx.moveTo(startX, startY);
          ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, endX, endY);
          ctx.strokeStyle = strokeColor;
          ctx.lineWidth = isNeg ? 1.8 : 1.5;
          if (isNeg) ctx.setLineDash([5, 4]);
          ctx.stroke();
          ctx.setLineDash([]);

          // Directional arrowhead at target port
          const angle = Math.atan2(endY - cp2y, endX - cp2x);
          drawArrowhead(ctx, endX, endY, angle, 7 * scale, strokeColor);

          // Midpoint relation pill
          const midX = 0.125 * startX + 0.375 * cp1x + 0.375 * cp2x + 0.125 * endX;
          const midY = 0.125 * startY + 0.375 * cp1y + 0.375 * cp2y + 0.125 * endY;
          const relLabel = e.relation.toLowerCase();
          ctx.font = `500 ${Math.round(9.5 * scale)}px "JetBrains Mono", ui-monospace, monospace`;
          const tw = ctx.measureText(relLabel).width + 10 * scale;
          const th = 15 * scale;
          ctx.fillStyle = "#121216";
          ctx.strokeStyle = isNeg ? "rgba(244, 63, 94, 0.45)" : "rgba(255, 255, 255, 0.1)";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(midX - tw * 0.5, midY - th * 0.5, tw, th, 4);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = isNeg ? "#FDA4AF" : "#A1A1AA";
          ctx.fillText(relLabel, midX - tw * 0.5 + 5 * scale, midY + 3.2 * scale);
          ctx.restore();
        }

        // 4. Heptabase 3-Tier Cards
        for (const n of SNAP.scene.nodes) {
          const pt = posMap.get(n.node_id);
          if (!pt) continue;

          let effectiveStatus = n.status;
          let wasRestoredAtScrubber = false;
          if (scrub && n.invalidated_at && n.invalidated_at > scrub) {
            effectiveStatus = "active";
            wasRestoredAtScrubber = true;
          }

          const isFocused = focusedNodeId === n.node_id;
          const isHovered = hoveredNodeId === n.node_id;
          const isDimmed = entityNodeSet && !entityNodeSet.has(n.node_id);
          const isWhatIf = n.branch_id !== "main";

          const x = pt[0] - cardW * 0.5;
          const y = pt[1] - cardH * 0.5;
          renderedNodeBoxes.push({ node: n, x, y, w: cardW, h: cardH });

          ctx.save();
          ctx.globalAlpha = isDimmed ? 0.25 : 1.0;

          // Subtle elevation shadow
          ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
          ctx.shadowBlur = isFocused || isHovered ? 22 : 12;
          ctx.shadowOffsetY = 4;

          // Card surface
          ctx.fillStyle = isFocused ? "#181820" : "#131317";
          ctx.strokeStyle = isFocused
            ? "#6366F1"
            : wasRestoredAtScrubber
              ? "#10B981"
              : effectiveStatus === "falsified"
                ? "rgba(244, 63, 94, 0.55)"
                : effectiveStatus === "stale"
                  ? "rgba(245, 158, 11, 0.55)"
                  : isWhatIf
                    ? "rgba(129, 140, 248, 0.5)"
                    : isHovered
                      ? "rgba(255, 255, 255, 0.22)"
                      : "rgba(255, 255, 255, 0.09)";
          ctx.lineWidth = isFocused ? 1.8 : 1.0;
          if (effectiveStatus === "falsified") {
            ctx.setLineDash([4, 3]);
          }

          ctx.beginPath();
          ctx.roundRect(x, y, cardW, cardH, 8 * scale);
          ctx.fill();
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.shadowBlur = 0;
          ctx.shadowOffsetY = 0;

          // Tier 1: Header (Status Dot + #id + Type Pill + Date)
          const dotColor =
            effectiveStatus === "falsified"
              ? "#F43F5E"
              : effectiveStatus === "stale"
                ? "#F59E0B"
                : isWhatIf
                  ? "#818CF8"
                  : "#10B981";
          ctx.fillStyle = dotColor;
          ctx.beginPath();
          ctx.arc(x + 12 * scale, y + 15 * scale, 3.2 * scale, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = "#F4F4F5";
          ctx.font = `600 ${Math.round(11 * scale)}px "JetBrains Mono", ui-monospace, monospace`;
          ctx.fillText(`#${n.node_id}`, x + 20 * scale, y + 18.5 * scale);

          const typeStr = n.node_type.toUpperCase();
          ctx.fillStyle = "#71717A";
          ctx.font = `500 ${Math.round(9.5 * scale)}px "JetBrains Mono", ui-monospace, monospace`;
          ctx.fillText(typeStr, x + 68 * scale, y + 18.5 * scale);

          const shortDate = (n.event_time ?? n.recorded_at).slice(5);
          const dateW = ctx.measureText(shortDate).width;
          ctx.fillStyle = "#52525B";
          ctx.fillText(shortDate, x + cardW - dateW - 10 * scale, y + 18.5 * scale);

          // Tier 2: Multi-line Wrapped CJK Body
          ctx.fillStyle = effectiveStatus === "falsified" ? "#71717A" : "#D4D4D8";
          ctx.font = `400 ${Math.round(11.5 * scale)}px -apple-system, BlinkMacSystemFont, "Inter", "PingFang SC", sans-serif`;
          const bodyLines = wrapCanvasText(
            ctx,
            n.content || n.node_type,
            cardW - 20 * scale,
            2,
          );
          bodyLines.forEach((ln, idx) => {
            ctx.fillText(ln, x + 10 * scale, y + (37 + idx * 15) * scale);
          });

          // Tier 3: Footer (Divider + Branch/Status + Line Jump Link)
          ctx.strokeStyle = "rgba(255, 255, 255, 0.05)";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(x + 10 * scale, y + cardH - 21 * scale);
          ctx.lineTo(x + cardW - 10 * scale, y + cardH - 21 * scale);
          ctx.stroke();

          ctx.font = `500 ${Math.round(9.5 * scale)}px "JetBrains Mono", ui-monospace, monospace`;
          ctx.fillStyle =
            effectiveStatus === "falsified"
              ? "#F43F5E"
              : effectiveStatus === "stale"
                ? "#F59E0B"
                : isWhatIf
                  ? "#818CF8"
                  : "#71717A";
          const footerLeft = wasRestoredAtScrubber
            ? "RESTORED @ T"
            : isWhatIf
              ? n.branch_id
              : effectiveStatus.toUpperCase();
          ctx.fillText(footerLeft, x + 10 * scale, y + cardH - 7.5 * scale);

          if (n.line_number > 0) {
            const lineTag = `L${n.line_number} ↗`;
            const lw = ctx.measureText(lineTag).width;
            ctx.fillStyle = isFocused || isHovered ? "#A5B4FC" : "#52525B";
            ctx.fillText(lineTag, x + cardW - lw - 10 * scale, y + cardH - 7.5 * scale);
          }

          ctx.restore();
        }
      }

      ctx.restore();
    }
    requestAnimationFrame(renderFrame);
  };

  requestAnimationFrame(renderFrame);
}

function initSplitPaneResizer() {
  const resizer = document.getElementById("split-resizer");
  const workspace = document.getElementById("obsidian-workspace");
  if (!resizer || !workspace) return;

  let dragging = false;
  resizer.addEventListener("mousedown", (e) => {
    e.preventDefault();
    dragging = true;
    resizer.classList.add("dragging");
    document.body.style.cursor = "col-resize";
  });

  window.addEventListener("mousemove", (e) => {
    if (!dragging) return;
    const sidebarWidth = 40 + 236; // ribbon + sidebar
    const available = window.innerWidth - sidebarWidth;
    const editorWidth = Math.min(Math.max(360, e.clientX - sidebarWidth), available - 360);
    const editorRatio = ((editorWidth / available) * 100).toFixed(1);
    const graphRatio = (100 - Number(editorRatio)).toFixed(1);
    workspace.style.gridTemplateColumns = `40px 236px ${editorRatio}fr 4px ${graphRatio}fr`;
  });

  window.addEventListener("mouseup", () => {
    if (!dragging) return;
    dragging = false;
    resizer.classList.remove("dragging");
    document.body.style.cursor = "";
  });
}

window.addEventListener("DOMContentLoaded", () => {
  initSplitPaneResizer();

  (["2d", "2.5d", "3d"] as const).forEach((dim) => {
    const btn = document.getElementById(`dim-btn-${dim}`);
    if (btn) {
      btn.onclick = () => void callIpc("set_viewport_dimension", { dimension: dim });
    }
  });

  const lpBtn = document.getElementById("toggle-live-preview-btn");
  if (lpBtn) {
    lpBtn.onclick = () => {
      livePreviewEnabled = !livePreviewEnabled;
      lpBtn.textContent = livePreviewEnabled ? "Live Preview" : "Source Mode";
      lpBtn.classList.toggle("active", livePreviewEnabled);
      if (editorView) {
        editorView.dispatch({
          effects: setLivePreviewEffect.of(livePreviewEnabled),
        });
      }
    };
  }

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
      panX = 30;
      panY = 20;
      zoom = 1.0;
      const zoomLabel = document.getElementById("canvas-zoom-label");
      if (zoomLabel) zoomLabel.textContent = "100%";
    };
  }

  const branchSelect = document.getElementById("branch-select") as HTMLSelectElement | null;
  if (branchSelect) {
    branchSelect.onchange = () => {
      void callIpc("set_active_branch", {
        branch_id: branchSelect.value,
        compare_with_main: true,
      });
    };
  }

  const themeSelect = document.getElementById("theme-select") as HTMLSelectElement | null;
  if (themeSelect) {
    themeSelect.onchange = () => {
      void callIpc("set_visual_theme", { theme_id: themeSelect.value });
    };
  }

  const undoBtn = document.getElementById("top-undo-btn");
  if (undoBtn) {
    undoBtn.onclick = () => void callIpc("undo_last_mutation", {});
  }

  const newCaseBtn = document.getElementById("new-case-btn");
  if (newCaseBtn) {
    newCaseBtn.onclick = () => {
      const slug = window.prompt("New Case ID (e.g. 2026-q4-strategy):", "2026-q4-strategy");
      if (!slug) return;
      const title = window.prompt("Case Title:", "2026 Q4 核心战略推演") || slug;
      void callIpc("create_markdown_file", { case_id: slug, title });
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
    };
  }

  const scrubber = document.getElementById("time-scrubber-input") as HTMLInputElement | null;
  const scrubberLabel = document.getElementById("time-scrubber-label");
  if (scrubber) {
    scrubber.oninput = () => {
      const idx = Number(scrubber.value);
      const pt = SCRUB_TIMELINE_POINTS[idx];
      if (scrubberLabel) {
        scrubberLabel.textContent = pt?.date ?? "LIVE";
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
    }
  });

  startHeptabaseWhiteboardLoop();
  void callIpc("snapshot_state", {});
  setInterval(() => {
    if (!saveDebounceTimer) {
      void callIpc("snapshot_state", {});
    }
  }, 2000);
});
