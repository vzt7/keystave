// Hardware smoke for the native layout path. Unlike the fixed-camera throughput
// probe this leaves every node at its production position and allows viewport culling.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { boot } from "./workbench.mjs";

export function installLifecycle() {
  const l = window.lab;
  Object.assign(l, {
    ipc: callIpc,
    layout: setSpatialLayoutAlgorithm,
    space: applyViewSpaceMode,
    stats: getWorkerComputeStats,
    transition: triggerSmoothTemporalSliceTransition,
    active: () => hasActiveNodeTemporalTransitions(wb.nodeTemporalStateMap),
    scene: () => getOrBuildSceneStatic(wb.SNAP, "3d"),
    draws: 0,
    onScene() {
      l.draws++;
      if (wb.activeViewPreset.startsWith("3d_space") && wb.volumetric3DMix > 0.99 &&
          !wb.pendingWorkerLayoutKey && !wb.viewDimTransitionState.isTransitioning && l.all.length) {
        l.ready ??= performance.now();
      }
    },
  });
}

// Deliberately delay one real worker reply until after a project switch.
// The application must ignore it regardless of the relative speed of disk and GPU.
function interceptWorker() {
  window.Worker = class extends Worker {
    set onmessage(handler) {
      super.onmessage = (event) => {
        if (window.lab?.hold && event.data.type === "solve_layout_and_routes_result") {
          window.lab.hold = false;
          window.lab.deliver = () => handler.call(this, event);
        } else handler.call(this, event);
      };
    }
  };
}

export async function lifecycle({ browser, root, output, dist, bundle, hash, data }) {
  const home = path.join(root, "lifecycle");
  fs.mkdirSync(home);
  const app = await boot(browser, home, output, dist);
  const { page } = app;
  const results = { hash, browser: browser.version(), auto: [], switches: [] };
  const save = () => fs.writeFileSync(path.join(output, "lifecycle.json"), JSON.stringify(results, null, 2));
  const ids = [];
  try {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");
    const metrics = async () => Object.fromEntries(
      (await cdp.send("Performance.getMetrics")).metrics.map(({ name, value }) => [name, value]));
    page.setDefaultTimeout(25000);
    page.on("pageerror", (error) => console.error(error));
    await page.addInitScript(interceptWorker);
    await page.route("https://keystave.test/workbench-bundle.js", (route) =>
      route.fulfill({ body: bundle, contentType: "application/javascript" }));
    await app.load();
    await page.locator("#onboarding-skip-btn").click();
    for (const [n, dir] of data) {
      const { id, start } = await page.evaluate(async ({ n, dir }) => {
        const l = window.lab;
        const start = performance.now();
        await l.ipc("open_or_init_project_directory", { path: dir });
        const snap = l.w.SNAP;
        if (snap.scene.nodes.length !== n || snap.scene.edges.length !== 2 * n)
          throw Error("Incomplete import " + JSON.stringify([n, snap.scene.nodes.length, snap.scene.edges.length]));
        return { id: snap.active_project_id, start };
      }, { n, dir });
      ids.push(id);
      await page.locator("#stage-toggle-canvas").click();
      if (await page.locator('#toggle-right-drawer-btn[data-drawer-open="true"]').count())
        await page.keyboard.press("Escape");
      await page.mouse.move(10, 10);
      await page.evaluate(() => {
        const l = window.lab;
        l.ready = null;
        l.space("3d", false);
        l.fit();
        l.wake();
      });
      await page.waitForFunction(() => !!window.lab.ready, null, { timeout: 8000 }).catch(async (error) => {
        console.log(await page.evaluate(() => {
          const { w, draws, count, ready } = window.lab;
          return [draws, count, ready, w.activeViewPreset, w.activeStageMode, w.volumetric3DMix,
            w.pendingWorkerLayoutKey, w.viewDimTransitionState, w.SNAP.scene.nodes.length, w.zoom, w.panX, w.panY];
        }));
        await page.screenshot({ path: path.join(output, "timeout.png") });
        throw error;
      });
      await page.waitForTimeout(1300);
      const record = await page.evaluate((start) => {
        const l = window.lab, w = l.w, scene = l.scene();
        const gl = l.renderer.getActiveGlContext();
        return {
          gpu: gl.getParameter(gl.getExtension("WEBGL_debug_renderer_info").UNMASKED_RENDERER_WEBGL),
          nodes: scene.filteredScene.renderableNodes.length, edges: scene.staticEdges.length,
          custom: w.customNodePosMap.size + w.customTerritoryOffsetMap.size,
          openTo3dMs: Math.round(l.ready - start), mapped: l.all.length, drawn: [l.count, l.wires],
          worker: l.stats().usedDedicatedWorker,
        };
      }, start);
      results.auto.push(record);
      save();
      console.log("Auto", record);
      assert.ok(record.gpu && !/SwiftShader|llvmpipe|software|lavapipe/i.test(record.gpu));
      assert.deepEqual([record.nodes, record.edges, record.custom], [n, 2 * n, 0]);
      await page.screenshot({ path: path.join(output, "auto-" + n + ".png") });
    }

    await page.evaluate(async () => {
      const l = window.lab;
      const pivot = l.w.SNAP.scene.nodes.find((n) => n.tier === "case" && n.status === "active");
      await l.ipc("create_what_if_branch", {
        branch_slug: "timing", case_id: pivot.case_id, pivot_node_id: pivot.node_id.replace(/^#/, ""),
        title: "Timing", hypothesis: "Layout and time slice", decision_content: "Compare branches",
        initial_relation: "depends_on",
      });
      if (l.w.SNAP.active_branch_id !== "what-if/timing") throw Error("No active branch");
      l.wake();
    });
    await page.waitForTimeout(1600);
    results.branch = await page.evaluate(async () => {
      const l = window.lab, w = l.w, scene = l.scene();
      const copies = w.SNAP.scene.nodes.filter((n) => n.branch_id === "what-if/timing" && !n.is_branch_step);
      if (!copies.length) throw Error("Missing inherited node");
      const n = copies[0];
      const date = n.event_time.slice(0, 10);
      await l.ipc("set_scrubber_timestamp", { timestamp: date });
      l.transition({ nodeIds: [n.node_id], date }, { prevDate: null });
      l.wake();
      return { copies: copies.length, nodes: scene.filteredScene.renderableNodes.length, edges: scene.staticEdges.length };
    });
    await page.mouse.move(10, 10);
    await page.waitForTimeout(4500);
    const beforeIdle = await metrics();
    const start = await page.evaluate(() => window.lab.draws);
    await page.waitForTimeout(1200);
    Object.assign(results.branch, await page.evaluate((start) => ({
      temporalActive: window.lab.active(), idleDraws: window.lab.draws - start,
    }), start));
    const afterIdle = await metrics();
    results.branch.windowMs = Math.round(1000 * (afterIdle.Timestamp - beforeIdle.Timestamp));
    results.branch.pageTaskMs = Math.round(1000 * (afterIdle.TaskDuration - beforeIdle.TaskDuration));
    console.log("Branch", results.branch);
    save();

    await page.evaluate(async () => {
      const l = window.lab;
      await l.ipc("set_scrubber_timestamp", { timestamp: null });
      await l.ipc("set_active_branch", { branch_id: "main" });
      l.space("3d", false);
    });
    await page.waitForFunction(() => !window.lab.w.pendingWorkerLayoutKey);
    await page.evaluate(() => {
      const l = window.lab;
      l.hold = true;
      l.layout(l.w.activeLayoutAlgo === "chronological" ? "radial_hub" : "chronological", false);
    });
    await page.waitForFunction(() => !!window.lab.deliver);
    // Discard an intermediate camera request, then cross a project boundary.
    await page.evaluate(() => window.lab.space("2d", false));
    for (const [i, id] of [...ids, ...ids].entries()) {
      const result = await page.evaluate(async ({ id, first }) => {
        const l = window.lab, w = l.w;
        await l.ipc("switch_project", { project_id: id });
        if (w.SNAP.active_project_id !== id) throw Error("Wrong project");
        if (first) {
          const generation = w.layoutSolveGeneration;
          l.deliver();
          l.deliver = null;
          await new Promise((resolve) => setTimeout(resolve, 0));
          l.stalePublished = w.layoutSolveGeneration !== generation;
        }
        l.space("3d", false);
        l.fit();
        l.wake();
        return { n: w.SNAP.scene.nodes.length, stalePublished: l.stalePublished };
      }, { id, first: i === 0 });
      await page.waitForFunction(() => !window.lab.w.pendingWorkerLayoutKey);
      await page.waitForTimeout(350);
      Object.assign(result, await page.evaluate(() => {
        const w = window.lab.w;
        const entries = [...w.canonicalSpatialLayoutCache.values(), ...w.lastSettledSpatialLayoutByMode.values()];
        return {
          layouts: w.canonicalSpatialLayoutCache.size,
          obsolete: entries.filter((e) => e.sceneNodesRef !== w.SNAP.scene.nodes ||
            e.sceneEdgesRef !== w.SNAP.scene.edges || e.vaultFilesRef !== w.SNAP.vault_files).length,
        };
      }));
      // Sample the page heap only after the interaction. Worker and GPU allocations
      // do not appear here. Reference checks above are the correctness gate.
      await cdp.send("HeapProfiler.collectGarbage");
      result.jsHeapMiB = Math.round((await metrics()).JSHeapUsedSize / 1048576);
      results.switches.push(result);
      console.log("Switch", result);
      save();
    }
    assert.deepEqual(app.errors, []);
    assert.ok(results.auto.every((a) => a.mapped === a.nodes && a.drawn[0] > 0 && a.drawn[1] > 0),
      "A clamped natural layout left an empty viewport");
    assert.ok(results.branch.nodes > 10000 && results.branch.edges > 20000);
    assert.equal(results.branch.temporalActive, false);
    assert.equal(results.branch.idleDraws, 0);
    assert.ok(results.switches.every((s) => !s.stalePublished && !s.obsolete && s.layouts <= 6));
  } finally {
    await app.close();
  }
}
