import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap, lineNumbers, highlightActiveLine } from "@codemirror/view";
import {
  createKeystoneLivePreviewExtension,
  highlightNewlyWovenLinesEffect,
  newlyWovenLinesField,
  setLivePreviewEffect,
} from "./codemirrorKeystonePlugin.ts";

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

const SCRUB_STEPS: Array<string | null> = [
  "2026-06-17",
  "2026-06-18",
  "2026-06-19",
  "2026-06-20",
  "2026-06-26",
  null,
];

let SNAP: RuntimeSnapshot | null = null;
let editorView: EditorView | null = null;
let currentEditorFilePath = "";
let isApplyingRemoteDoc = false;
let livePreviewEnabled = true;
let saveDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let focusedNodeId: string | null = null;

// Graph viewport interactive camera state
let panX = 0;
let panY = 0;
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

async function callIpc(command: string, payload: Record<string, unknown> = {}): Promise<RuntimeSnapshot> {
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

function initCodeMirrorEditor(mountEl: HTMLElement, initialDoc: string) {
  const startState = EditorState.create({
    doc: initialDoc,
    extensions: [
      lineNumbers(),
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
              statusEl.textContent = `Cursor ⇄ Node #${cleanId}`;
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
              void saveMarkdownNow(SNAP.active_file_path, view.state.doc.toString());
            }
            return true;
          },
        },
      ]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged && !isApplyingRemoteDoc && SNAP) {
          const fileToSave = SNAP.active_file_path;
          const newContent = update.state.doc.toString();
          setSaveStatus("● Editing...");
          if (saveDebounceTimer) {
            clearTimeout(saveDebounceTimer);
          }
          saveDebounceTimer = setTimeout(() => {
            void saveMarkdownNow(fileToSave, newContent);
          }, 380);
        }
      }),
    ],
  });

  editorView = new EditorView({
    state: startState,
    parent: mountEl,
  });

  // Delegate clicks on inline @Entity or #node-id pills inside CodeMirror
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
      focusedNodeId = raw;
    }
  });
}

async function saveMarkdownNow(relPath: string, content: string) {
  setSaveStatus("↻ Syncing AST & SQLite...");
  const t0 = performance.now();
  await callIpc("save_markdown_file", { rel_path: relPath, content });
  const elapsed = (performance.now() - t0).toFixed(1);
  setSaveStatus(`✓ Saved & Synced (${elapsed}ms)`);
}

function setSaveStatus(text: string) {
  const el = document.getElementById("save-status-badge");
  if (el) el.textContent = text;
}

function jumpEditorToLine(lineNumber: number, highlightBreathing = false) {
  if (!editorView) return;
  const lineNo = Math.min(Math.max(1, lineNumber), editorView.state.doc.lines);
  const line = editorView.state.doc.line(lineNo);
  editorView.dispatch({
    selection: { anchor: line.from },
    effects: [
      EditorView.scrollIntoView(line.from, { y: "center" }),
      ...(highlightBreathing ? [highlightNewlyWovenLinesEffect.of([lineNo])] : []),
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

function syncWorkspaceUi() {
  if (!SNAP) return;

  // Apply root theme attribute
  document.documentElement.dataset.theme = SNAP.active_theme_id;

  // 1. Vault File Explorer list
  const fileListEl = document.getElementById("vault-file-list");
  if (fileListEl) {
    fileListEl.innerHTML = SNAP.vault_files
      .map((f) => {
        const active = f.rel_path === SNAP?.active_file_path ? "active" : "";
        const badge = f.kind === "principle" ? "⚖️" : "📄";
        return `<li class="tree-item ${active}" data-rel-path="${f.rel_path}">
          <span class="tree-icon">${badge}</span>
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

  // 2. Entity Tags list in Left Sidebar
  const entityPillsEl = document.getElementById("sidebar-entity-list");
  if (entityPillsEl) {
    entityPillsEl.innerHTML = [
      `<button class="entity-chip ${!SNAP.highlighted_entity ? "active" : ""}" data-entity="">All</button>`,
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

  // 3. Recent Mutations / Activity Undo Drawer in Left Sidebar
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
                <button class="mut-undo-btn" data-mut="${m.mutation_id}">↺ Undo</button>
              </div>
            </li>`,
          )
          .join("")
      : `<li class="mut-empty">暂无最近变更记录</li>`;

    mutListEl.querySelectorAll<HTMLButtonElement>(".mut-undo-btn").forEach((btn) => {
      btn.onclick = () => {
        void callIpc("undo_last_mutation", { mutation_id: btn.dataset.mut });
      };
    });
  }

  // 4. Sync CodeMirror 6 Editor Content when active file changes or external/AI write occurs
  const activeTabTitle = document.getElementById("active-tab-filename");
  if (activeTabTitle) {
    activeTabTitle.textContent = SNAP.active_file_path;
  }

  const mountEl = document.getElementById("cm6-editor-host");
  if (mountEl && !editorView) {
    currentEditorFilePath = SNAP.active_file_path;
    initCodeMirrorEditor(mountEl, SNAP.active_file_content);
  } else if (editorView) {
    const currentDoc = editorView.state.doc.toString();
    const fileSwitched = currentEditorFilePath !== SNAP.active_file_path;
    if (fileSwitched || (currentDoc !== SNAP.active_file_content && !saveDebounceTimer)) {
      const oldLineCount = editorView.state.doc.lines;
      currentEditorFilePath = SNAP.active_file_path;
      isApplyingRemoteDoc = true;
      editorView.dispatch({
        changes: {
          from: 0,
          to: editorView.state.doc.length,
          insert: SNAP.active_file_content,
        },
      });
      // If lines grew (e.g. from Cmd+K AI weave or external MCP write), highlight newly woven lines!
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

  // 5. Sync Dimension buttons & Telemetry Pill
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
      `<span>⚡ <strong>wgpu ${(f.frame_time_micros / 1000).toFixed(2)}ms</strong> (120fps)</span>` +
      `<span>Nodes: <strong>${f.active_visible_nodes_at_scrubber}/${f.node_count}</strong></span>` +
      `<span>Edges: <strong>${f.edge_count}</strong></span>` +
      (f.restored_falsified_nodes_at_scrubber > 0
        ? `<span class="restored-pill">⏪ Restored @ ${SNAP.scrubber_timestamp}: ${f.restored_falsified_nodes_at_scrubber}</span>`
        : "");
  }
}

function projectNodePosition(
  node: NodeLayoutItem,
  dim: "2d" | "2.5d" | "3d",
  width: number,
  height: number,
): [number, number] {
  const p = dim === "2d" ? node.pos_2d : dim === "3d" ? node.pos_3d : node.pos_2_5d;
  const rawX = (p.x - 18) * 11.5 * zoom + panX;
  const rawY =
    (dim === "2d" ? (p.y - 10) * 9.5 : (p.y - 8) * 8.5 - p.z * 7.2) * zoom + panY;
  return [width * 0.25 + rawX, height * 0.45 + rawY];
}

function startGraphCanvasLoop() {
  const canvas = document.getElementById("bitemporal-graph-canvas") as HTMLCanvasElement | null;
  if (!canvas) return;

  canvas.addEventListener("mousedown", (e) => {
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    // Check if user clicked on a node card -> Bidirectional jump to CodeMirror 6 line!
    for (let i = renderedNodeBoxes.length - 1; i >= 0; i--) {
      const box = renderedNodeBoxes[i];
      if (mx >= box.x && mx <= box.x + box.w && my >= box.y && my <= box.y + box.h) {
        focusedNodeId = box.node.node_id;
        const targetRelPath = `cases/${box.node.case_id}.md`;
        if (SNAP && SNAP.active_file_path !== targetRelPath) {
          void callIpc("open_markdown_file", { rel_path: targetRelPath }).then(() => {
            if (box.node.line_number > 0) {
              jumpEditorToLine(box.node.line_number, true);
            }
          });
        } else if (box.node.line_number > 0) {
          jumpEditorToLine(box.node.line_number, true);
        }
        return;
      }
    }

    isDraggingGraph = true;
    dragStartX = e.clientX - panX;
    dragStartY = e.clientY - panY;
  });

  window.addEventListener("mousemove", (e) => {
    if (!isDraggingGraph) return;
    panX = e.clientX - dragStartX;
    panY = e.clientY - dragStartY;
  });

  window.addEventListener("mouseup", () => {
    isDraggingGraph = false;
  });

  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.08 : 0.92;
      zoom = Math.min(2.6, Math.max(0.45, zoom * factor));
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
          ? "#0B192C"
          : theme === "outer_wilds_stars"
            ? "#090D16"
            : "#0B0E14";
      ctx.fillRect(0, 0, cw, ch);

      // Subtle Obsidian dot/grid matrix
      ctx.strokeStyle = "rgba(148, 163, 184, 0.07)";
      ctx.lineWidth = 1;
      const gridStep = 36 * zoom;
      for (let gx = ((panX % gridStep) + gridStep) % gridStep; gx < cw; gx += gridStep) {
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, ch);
        ctx.stroke();
      }
      for (let gy = ((panY % gridStep) + gridStep) % gridStep; gy < ch; gy += gridStep) {
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(cw, gy);
        ctx.stroke();
      }

      renderedNodeBoxes = [];

      if (SNAP && SNAP.scene) {
        const dim = SNAP.active_dimension;
        const scrub = SNAP.scrubber_timestamp;
        const highlightedEntity = SNAP.highlighted_entity;
        const entityNodeSet = highlightedEntity
          ? new Set(SNAP.scene.entity_ribbons[highlightedEntity]?.node_ids ?? [])
          : null;

        const posMap = new Map<string, [number, number]>();
        for (const n of SNAP.scene.nodes) {
          if (scrub && n.recorded_at > scrub) continue;
          posMap.set(n.node_id, projectNodePosition(n, dim, cw, ch));
        }

        // 1. Draw Polarized Causal Edges & What-If Tracks
        for (const e of SNAP.scene.edges) {
          const p0 = posMap.get(e.source_id);
          const p3 = posMap.get(e.target_id);
          if (!p0 || !p3) continue;

          const isNeg = e.polarity === "-" || e.polarity === "negative";
          const isWhatIf = e.branch_id !== "main";

          ctx.save();
          ctx.beginPath();
          ctx.moveTo(p0[0], p0[1]);
          const midX = (p0[0] + p3[0]) * 0.5;
          const arch = isWhatIf ? -28 * zoom : -12 * zoom;
          ctx.bezierCurveTo(midX, p0[1] + arch, midX, p3[1] + arch, p3[0], p3[1]);

          ctx.strokeStyle = isNeg
            ? "#F43F5E"
            : isWhatIf
              ? "#A855F7"
              : theme === "blueprint_cad"
                ? "#38BDF8"
                : "#F59E0B";
          ctx.lineWidth = isNeg ? 2.4 : 2.0;
          if (isNeg) ctx.setLineDash([6, 4]);
          ctx.stroke();
          ctx.restore();
        }

        // 2. Draw Highlighted @Entity Thread Ribbon
        if (highlightedEntity && SNAP.scene.entity_ribbons[highlightedEntity]) {
          const ids = SNAP.scene.entity_ribbons[highlightedEntity].node_ids;
          ctx.save();
          ctx.strokeStyle = "rgba(34, 211, 238, 0.85)";
          ctx.lineWidth = 4.5;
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

        // 3. Draw Node Cards (Click to jump to Markdown line!)
        for (const n of SNAP.scene.nodes) {
          const pt = posMap.get(n.node_id);
          if (!pt) continue;

          let effectiveStatus = n.status;
          if (scrub && n.invalidated_at && n.invalidated_at > scrub) {
            effectiveStatus = "active";
          }

          const isFocused = focusedNodeId === n.node_id;
          const isDimmed = entityNodeSet && !entityNodeSet.has(n.node_id);
          const cardW = 152 * Math.min(1.15, Math.max(0.85, zoom));
          const cardH = 54 * Math.min(1.15, Math.max(0.85, zoom));
          const x = pt[0] - cardW * 0.5;
          const y = pt[1] - cardH * 0.5;

          renderedNodeBoxes.push({ node: n, x, y, w: cardW, h: cardH });

          ctx.save();
          ctx.globalAlpha = isDimmed ? 0.28 : 1.0;
          ctx.fillStyle = isFocused ? "#1E293B" : "#111726";
          ctx.strokeStyle = isFocused
            ? "#38BDF8"
            : effectiveStatus === "falsified"
              ? "#F43F5E"
              : effectiveStatus === "stale"
                ? "#FBBF24"
                : n.branch_id !== "main"
                  ? "#A855F7"
                  : "#F59E0B";
          ctx.lineWidth = isFocused ? 2.8 : 1.8;

          ctx.beginPath();
          ctx.roundRect(x, y, cardW, cardH, 7);
          ctx.fill();
          ctx.stroke();

          // Header row: #id + [type] + date
          ctx.fillStyle = "#F8FAFC";
          ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
          ctx.fillText(
            `${n.node_id} · ${n.node_type.toUpperCase()}`,
            x + 8,
            y + 17,
          );

          // Summary text (CJK)
          ctx.fillStyle = effectiveStatus === "falsified" ? "#FDA4AF" : "#CBD5E1";
          ctx.font = "11px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif";
          const snippet =
            n.content.length > 12 ? `${n.content.slice(0, 12)}…` : n.content || effectiveStatus;
          ctx.fillText(snippet, x + 8, y + 34);

          // Line link hint
          ctx.fillStyle = "#64748B";
          ctx.font = "10px ui-monospace, monospace";
          ctx.fillText(
            `L${n.line_number || 1} · ${n.event_time ?? n.recorded_at}`,
            x + 8,
            y + 47,
          );
          ctx.restore();
        }
      }

      ctx.restore();
    }
    requestAnimationFrame(renderFrame);
  };

  requestAnimationFrame(renderFrame);
}

window.addEventListener("DOMContentLoaded", () => {
  // Bind Topbar Dimension Switchers
  (["2d", "2.5d", "3d"] as const).forEach((dim) => {
    const btn = document.getElementById(`dim-btn-${dim}`);
    if (btn) {
      btn.onclick = () => void callIpc("set_viewport_dimension", { dimension: dim });
    }
  });

  // Bind Live Preview toggle button
  const lpBtn = document.getElementById("toggle-live-preview-btn");
  if (lpBtn) {
    lpBtn.onclick = () => {
      livePreviewEnabled = !livePreviewEnabled;
      lpBtn.textContent = livePreviewEnabled ? "◉ Live Preview" : "○ Source Mode";
      lpBtn.classList.toggle("active", livePreviewEnabled);
      if (editorView) {
        editorView.dispatch({
          effects: setLivePreviewEffect.of(livePreviewEnabled),
        });
      }
    };
  }

  // Bind Theme Selector
  const themeSelect = document.getElementById("theme-select") as HTMLSelectElement | null;
  if (themeSelect) {
    themeSelect.onchange = () => {
      void callIpc("set_visual_theme", { theme_id: themeSelect.value });
    };
  }

  // Bind Undo Button
  const undoBtn = document.getElementById("top-undo-btn");
  if (undoBtn) {
    undoBtn.onclick = () => void callIpc("undo_last_mutation", {});
  }

  // Bind New Case Button
  const newCaseBtn = document.getElementById("new-case-btn");
  if (newCaseBtn) {
    newCaseBtn.onclick = () => {
      const slug = window.prompt("输入新案卷 ID (如 2026-q4-strategy):", "2026-q4-strategy");
      if (!slug) return;
      const title = window.prompt("输入新案卷标题:", "2026 Q4 核心战略推演") || slug;
      void callIpc("create_markdown_file", { case_id: slug, title });
    };
  }

  // Bind Inline Cmd+K Trigger & Form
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
      setSaveStatus("✨ AI Structuring & Weaving into .md...");
      await callIpc("submit_cmd_k_dump", { raw_text: text });
      setSaveStatus("✓ AI Node Woven (Click ↺ Undo to revert)");
    };
  }

  // Bind Time-Travel Scrubber
  const scrubber = document.getElementById("time-scrubber-input") as HTMLInputElement | null;
  const scrubberLabel = document.getElementById("time-scrubber-label");
  if (scrubber) {
    scrubber.oninput = () => {
      const idx = Number(scrubber.value);
      const ts = SCRUB_STEPS[idx] ?? null;
      if (scrubberLabel) {
        scrubberLabel.textContent = ts ? `⏪ ${ts}` : "LIVE (Now)";
      }
      void callIpc("set_scrubber_timestamp", { timestamp: ts });
    };
  }

  // Global keyboard shortcuts (Cmd+K, Escape)
  window.addEventListener("keydown", (ev) => {
    if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "k") {
      ev.preventDefault();
      openInlineCmdKModal();
    } else if (ev.key === "Escape") {
      closeInlineCmdKModal();
    }
  });

  startGraphCanvasLoop();
  void callIpc("snapshot_state", {});
  setInterval(() => {
    if (!saveDebounceTimer) {
      void callIpc("snapshot_state", {});
    }
  }, 2000);
});
