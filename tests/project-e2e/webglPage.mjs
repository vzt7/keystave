// These functions run only inside the isolated Playwright page. The probe counts
// submitted strips, excluding particles, and timestamps the completed node pass.
export function installProbe() {
  const l = (window.lab = {
    w: wb,
    renderer: sharedSdfStudioRenderer,
    fit: () => resetCameraViewAndFit(false),
    wake: () => wakeCanvasFrameLoop(),
    key: getCustomNodePosKey,
    drawer: () => expandRightDrawer({ mode: "pinned", view: "doc", persist: false }),
    reset: () => setSingleCanvasNodeSelection(null),
    open: (path) => callIpc("open_markdown_file", { rel_path: path }),
    // Use the fixture catalog as an independent oracle for the navigation code.
    file: (id) => wb.SNAP.vault_files.find((entry) => entry.id === id && entry.kind !== "source")?.rel_path,
    opens: 0,
    inflight: 0,
  });
  const invoke = window.__TAURI__.core.invoke;
  window.__TAURI__.core.invoke = async (cmd, ...args) => {
    if (args[0]?.command !== "open_markdown_file") return invoke(cmd, ...args);
    l.opens++;
    l.inflight++;
    try {
      return await invoke(cmd, ...args);
    } finally {
      l.inflight--;
    }
  };
  const edges = sharedCanvasEdgePass.renderEdges;
  sharedCanvasEdgePass.renderEdges = function (gl, params) {
    if (!l.installed) {
      const draw = gl.drawArraysInstanced.bind(gl);
      gl.drawArraysInstanced = (mode, first, count, instances) => {
        if (l.inEdges && mode === gl.TRIANGLE_STRIP) l.wires += instances;
        if (l.inNodes && mode === gl.TRIANGLES && count === 6) l.instances += instances;
        draw(mode, first, count, instances);
      };
      l.installed = true;
    }
    l.included = true;
    l.camera = !!params.camera;
    l.wires = 0;
    l.inEdges = true;
    try {
      const ok = edges.call(this, gl, params);
      if (!ok) l.wires = -1;
      return ok;
    } finally {
      l.inEdges = false;
    }
  };
  const draw = sharedSdfStudioRenderer.renderNodesPass;
  sharedSdfStudioRenderer.renderNodesPass = function (ctx, scene) {
    l.instances = 0;
    l.inNodes = true;
    const ok = draw.call(this, ctx, scene);
    l.inNodes = false;
    l.count = ok ? scene.nodes.length : 0;
    if (l.run) {
      const t = performance.now(),
        r = l.run,
        p = r.picks.at(-1);
      if (!ok || !l.included || !l.camera || l.instances !== r.n || l.count !== r.n || l.wires !== 2 * r.n)
        r.bad.push([l.count, l.instances, l.wires, l.camera]);
      l.included = false;
      r.frames.push(t);
      if (p && !p.draw && wb.focusedNodeId === p.id && l.all[p.slot]?.[1]?.gpuInput?.isFocused)
        p.draw = t - p.t;
    }
    return ok;
  };
}
// The fixed per-document layout fits all three scales in the same viewport.
export function compact() {
  const l = window.lab,
    w = l.w;
  const tx = w.activeSandboxLookAtX,
    ty = w.activeSandboxLookAtY,
    tz = w.activeSandboxLookAtZ;
  const r = document.querySelector("#bitemporal-graph-canvas").getBoundingClientRect();
  const docs = Object.values(
    Object.groupBy(
      l.all.map(([, v]) => v),
      (v) => v.node.case_id,
    ),
  );
  const dim = Math.ceil(Math.sqrt(docs.length)),
    pitch = 5250 / dim;
  for (const [j, doc] of docs.entries()) {
    const x = tx + pitch * ((j % dim) - (dim - 1) / 2),
      y = ty + pitch * (Math.floor(j / dim) - (dim - 1) / 2);
    for (const [k, v] of doc.entries()) {
      const theta = k * 2.3999632297,
        rad = pitch * 0.455 * Math.sqrt((k + 0.5) / doc.length);
      w.customNodePosMap.set(l.key(v.cleanId, v.node.branch_id, "3d"), {
        wx: x + rad * Math.cos(theta),
        wy: y + rad * Math.sin(theta),
        wz: tz + 90 * Math.sin(k * 1.65),
      });
    }
  }
  const zoom = 0.1;
  w.zoom = w.targetZoom = zoom;
  w.panX = w.targetPanX = (r.width + Math.min(210, r.width - 710)) / 2 - tx * zoom;
  w.panY = w.targetPanY = 380 - ty * zoom;
  l.wake();
  return [docs.length, r.width, r.height, w.cameraYaw, w.cameraPitch, zoom];
}
export async function prepare() {
  const l = window.lab,
    w = l.w,
    byFile = new Map(),
    rect = document.querySelector("#bitemporal-graph-canvas").getBoundingClientRect();
  l.slots = new Map(l.all.map(([k, v]) => [v.cleanId, v.slot]));
  const boxes = w.renderedNodeHitBoxes;
  // The renderer's culling margin extends past the viewport. Check actual
  // projected centers once, outside the measured interaction.
  for (const [, v] of l.all) {
    const x = v.roofX * w.zoom + w.panX,
      y = v.roofY * w.zoom + w.panY;
    if (!(x >= 0 && x <= rect.width && y >= 0 && y <= rect.height))
      throw Error("Offscreen node " + v.cleanId);
  }
  l.point = (b) => {
    const px = b.wx * w.zoom + b.ww * w.zoom * 0.5 + w.panX,
      py = b.wy * w.zoom + b.wh * w.zoom * 0.5 + w.panY;
    if (px < 235 || px > rect.width - 36 || py < 96 || py > rect.height - 100) return;
    const x = Math.floor(px + rect.left),
      y = Math.floor(py + rect.top);
    const ax = (x - rect.left - w.panX) / w.zoom,
      ay = (y - rect.top - w.panY) / w.zoom;
    if (
      w.renderedNodeHitBoxes.findLast(
        (d) => d.isSelectable && ax >= d.wx && ay >= d.wy && ax <= d.wx + d.ww && ay <= d.wy + d.wh,
      ) !== b
    )
      return;
    return {
      x,
      y,
      id: b.node_id,
      file: l.file(b.case_id),
      fileLine: b.line_number,
      slot: l.slots.get(b.node_id),
    };
  };
  for (let i = boxes.length - 1; i >= 0; i--) {
    const b = boxes[i];
    if (!b.isSelectable) continue;
    const file = l.file(b.case_id);
    if (!file) continue;
    if (!byFile.has(file)) byFile.set(file, []);
    const group = byFile.get(file);
    if (group.length >= 12) continue;
    const p = l.point(b);
    if (p && group.every((q) => Math.hypot(q.x - p.x, q.y - p.y) > 5)) group.push(p);
  }
  l.groups = [...byFile.entries()]
    .filter(([, v]) => v.length >= 3)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, group]) => group);
  if (l.groups.length < 4)
    throw Error("missing groups " + JSON.stringify([...byFile].map(([a, g]) => [a, g.length])));
  l.reset();
  await l.open(l.groups[0][0].file);
  const g = l.renderer.getActiveGlContext();
  return {
    gpu: g.getParameter(g.getExtension("WEBGL_debug_renderer_info").UNMASKED_RENDERER_WEBGL),
    groups: l.groups.length,
    count: l.count,
    wires: l.wires,
    preset: w.activeViewPreset,
    drawer: w.rightPanelView,
    state: w.canvasDrawerState,
  };
}
// Dispatch against actual hit boxes. In the race, click B then C, then a different
// line in B as soon as the first reply lands. Only the last target must win.
export async function run({ N, mode, opened, index, interval }) {
  const l = window.lab,
    w = l.w,
    canvas = document.querySelector("#bitemporal-graph-canvas"),
    editor = w.editorView;
  const frame = () => new Promise(requestAnimationFrame);
  const tick = () => performance.now();
  const focus = (p) =>
    p.id === w.focusedNodeId && w.selectedNodeIds.has(p.id) && w.selectedNodeIds.size === 1;
  function visible(p) {
    const { doc, selection } = editor.state;
    const selected = doc.lineAt(selection.main.from);
    if (selected.number + w.currentFrontmatterLineCount !== p.fileLine ||
        selected.from !== selection.main.from || selected.to !== selection.main.to ||
        !selected.text.includes("#" + p.id + " ")) return false;
    const line = editor.contentDOM.querySelector(".cm-ks-ai-woven-line");
    if (!line || doc.lineAt(editor.posAtDOM(line)).number !== selected.number) return false;
    const loc = line.getBoundingClientRect(),
      sc = editor.scrollDOM.getBoundingClientRect();
    return (
      loc.height > 0 && loc.bottom > sc.top && loc.top < sc.bottom && sc.width > 0 && loc.left < innerWidth
    );
  }
  const groups = l.groups,
    base = groups.findIndex((g) => g[0].file === w.SNAP.active_file_path);
  if (base < 0) throw Error("unexpected start file " + w.SNAP.active_file_path);
  const next = (i) => groups[(base + i) % groups.length];
  const first = mode === "first",
    burst = mode === "rapid",
    race = mode === "race",
    series = mode === "cross";
  const plans = burst
    ? [1, 2, 1, 3, 2, 1, 2, 1]
    : race
      ? [1, 2, 1]
      : first
        ? [0]
        : series
          ? [1, 2, 3, 4, 5, 6]
          : [0, 0, 0, 0, 0, 0];
  const r = {
    n: N,
    mode,
    opened,
    index,
    interval,
    frames: [],
    picks: [],
    bad: [],
    opens: l.opens,
    overlap: 0,
  };
  if (first && w.focusedNodeId) throw Error("first selection was not empty");
  function send() {
    const i = r.picks.length,
      group = next(plans[i]);
    let goal;
    for (let j = 0; j < group.length; j++) {
      const target = group[(i + index + j + Number(!first)) % group.length];
      if (target.id === w.focusedNodeId) continue;
      const b = w.renderedNodeHitBoxes.findLast((b) => b.node_id === target.id && b.isSelectable);
      if (b && (goal = l.point(b))) break;
    }
    if (!goal) throw Error("no hit in " + group[0].file);
    if (l.inflight) r.overlap++;
    const p = { ...goal, t: tick() };
    if (burst) p.targetTime = r.start + i * interval;
    r.picks.push(p);
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"])
      canvas.dispatchEvent(
        new (type.startsWith("pointer") ? PointerEvent : MouseEvent)(type, {
          bubbles: true,
          cancelable: true,
          buttons: type.endsWith("down") ? 1 : 0,
          button: 0,
          clientX: p.x,
          clientY: p.y,
          view: window,
        }),
      );
    if (!focus(p)) throw Error("wrong hit " + JSON.stringify([p, w.focusedNodeId]));
  }
  await frame();
  r.start = tick();
  l.run = r;
  if (race) {
    l.afterApply = () => {
      if (w.SNAP.active_file_path !== next(1)[0].file) return;
      l.afterApply = null;
      queueMicrotask(() => {
        r.atReturn = l.inflight;
        send();
      });
    };
    send();
    send();
  } else {
    send();
    if (burst) {
      for (let i = 1; i < plans.length; i++)
        setTimeout(
          () => {
            send();
          },
          Math.max(0, r.start + interval * i - tick()),
        );
    }
  }
  const duration = first ? 1000 : burst ? 1000 : race ? 350 : 3000;
  do {
    await frame();
    const p = r.picks.at(-1),
      t = tick();
    if (w.SNAP.active_file_path === p.file && focus(p)) {
      p.active ??= t - p.t;
      if (opened && !p.line && visible(p)) p.line = tick() - p.t;
    } else if (p.active) {
      delete p.active;
      delete p.line;
    }
    if (!race && !burst && r.picks.length < plans.length) {
      if (t - p.t >= 490 && p.active && (!opened || p.line)) send();
    }
    const final = r.picks.length === plans.length;
    if (
      final &&
      !l.inflight &&
      t - r.start >= duration &&
      t - p.t >= (burst || race ? 240 : 440) &&
      (!opened || p.line || w.SNAP.active_file_path !== p.file || t - p.t > 900)
    )
      break;
    if (t - r.start > duration + 5000)
      throw Error(
        "stalled " +
          JSON.stringify({
            p,
            now: w.SNAP.active_file_path,
            selected: editor.state.sliceDoc(editor.state.selection.main.from, editor.state.selection.main.to),
            line: editor.contentDOM.querySelector(".cm-ks-ai-woven-line")?.outerHTML.slice(0, 240),
          }),
      );
  } while (true);
  r.end = tick();
  l.run = null;
  l.afterApply = null;
  const p = r.picks.at(-1);
  r.opens = l.opens - r.opens;
  r.final = {
    focus: w.focusedNodeId,
    path: w.SNAP.active_file_path,
    body: editor.state.doc.toString().includes("#" + p.id + " "),
    line: opened
      ? visible(p)
      : w.pendingCanvasEditorJump?.nodeId === p.id &&
        w.pendingCanvasEditorJump.path === p.file &&
        w.pendingCanvasEditorJump.line === p.fileLine &&
        w.pendingCanvasEditorJump.doc === editor.state.doc,
  };
  r.correct = focus(p) && r.final.path === p.file && r.final.body && r.final.line;
  r.fps = (1000 * r.frames.length) / (r.end - r.start);
  if (
    l.renderer.getActiveGlContext().isContextLost() ||
    !l.renderer.isDirectScreenMode() ||
    !r.frames.length ||
    r.bad.length ||
    !p.draw
  )
    throw Error(
      "invalid frame " + JSON.stringify({ p, bad: r.bad.slice(0, 5), entry: l.all[p.slot]?.[1]?.cleanId }),
    );

  return r;
}

// Keep the full graph in view during a drag and a smooth wheel cycle.
export async function camera(mode) {
  const { w } = window.lab;
  const canvas = document.querySelector("#bitemporal-graph-canvas");
  const rect = canvas.getBoundingClientRect();
  const cx = rect.left + rect.width / 2,
    cy = rect.top + 380;
  const orbit = mode === "orbit";
  const wait = () => new Promise(requestAnimationFrame);
  const mouse = (kind, dx, dy) => {
    // Pointer input wakes the idle frame loop before the corresponding mouse event.
    for (const type of ["pointer" + kind, "mouse" + kind])
      canvas.dispatchEvent(
        new (type.startsWith("pointer") ? PointerEvent : MouseEvent)(type, {
          bubbles: true,
          cancelable: true,
          button: 0,
          buttons: type.endsWith("up") ? 0 : 1,
          clientX: cx + dx,
          clientY: cy + dy,
          view: window,
        }),
      );
  };
  const sample = () => (orbit ? w.cameraYaw : w.zoom);
  let maxChange = 0;
  const initial = sample();
  await wait();
  if (orbit) mouse("down", 465, -140);
  const result = { mode, n: window.lab.count, bad: [], frames: [], picks: [], start: performance.now() };
  window.lab.run = result;
  do {
    const t = Math.min(1, (performance.now() - result.start) / 3000);
    const angle = t * 2 * Math.PI;
    if (orbit) {
      mouse("move", 465 + 120 * Math.sin(angle), -140 + 25 * Math.sin(2 * angle));
    } else {
      const target = initial * (1 + 0.13 * (1 - Math.cos(angle)));
      const change = Math.log(target / w.targetZoom);
      if (Math.abs(change) > 0.0002) {
        canvas.dispatchEvent(
          new WheelEvent("wheel", {
            clientX: cx,
            clientY: cy,
            bubbles: true,
            cancelable: true,
            deltaY: -54 * Math.atanh(Math.max(-0.94, Math.min(0.94, change / (54 * 0.0024)))),
          }),
        );
      }
    }
    await wait();
    maxChange = Math.max(maxChange, Math.abs(sample() - initial));
  } while (performance.now() - result.start < 3000);
  result.end = performance.now();
  window.lab.run = null;
  if (orbit) mouse("up", 465, -140);
  if (maxChange < (orbit ? 0.1 : 0.01))
    throw Error(
      mode +
        " did not move the camera " +
        JSON.stringify({
          initial,
          maxChange,
          view: w.activeViewPreset,
          yaw: w.targetCameraYaw,
          frames: result.frames.length,
        }),
    );
  result.fps = (result.frames.length * 1000) / (result.end - result.start);
  return { ...result, maxChange, correct: result.frames.length > 0 && !result.bad.length };
}
