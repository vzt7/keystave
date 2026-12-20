import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { REPO_ROOT } from "../agentic-e2e/harness.ts";
import { boot } from "./workbench.mjs";
import { openFolder, submit } from "./scenarios.mjs";

const keep = process.argv.includes("--keep");
const useWebgl = process.env.KS_MEDIUM_WEBGL === "1";
const base = keep ? path.join(REPO_ROOT, "demo-projects") : os.tmpdir();
fs.mkdirSync(base, { recursive: true });
const root = fs.realpathSync(fs.mkdtempSync(path.join(base, "ks-medium-probe-")));
const projects = path.join(root, "projects");
const output = keep ? path.join(root, "report") : path.join(REPO_ROOT, "target/project-e2e", path.basename(root));
fs.mkdirSync(output, { recursive: true });
const projectDir = path.join(projects, "proj-stress-mesh");

function sourceBundleStats(dir) {
  const nodeCase = new Map();
  for (const tier of ["cases", "principles"]) {
    const tierDir = path.join(dir, ".keystave", tier);
    for (const file of fs.readdirSync(tierDir).filter((name) => name.endsWith(".md"))) {
      const caseId = file.slice(0, -3);
      for (const line of fs.readFileSync(path.join(tierDir, file), "utf8").split(/\r?\n/)) {
        const node = line.match(/^(?:- |#+ )\[[^\]]+\] #(\S+)/);
        if (node) nodeCase.set(node[1], caseId);
      }
    }
  }
  const pairs = new Map();
  for (const tier of ["cases", "principles"]) {
    const tierDir = path.join(dir, ".keystave", tier);
    for (const file of fs.readdirSync(tierDir).filter((name) => name.endsWith(".md"))) {
      const currentCase = file.slice(0, -3);
      let currentNode = null;
      for (const line of fs.readFileSync(path.join(tierDir, file), "utf8").split(/\r?\n/)) {
        const node = line.match(/^(?:- |#+ )\[[^\]]+\] #(\S+)/);
        if (node) currentNode = node[1];
        const edge = line.match(/^\s+- (?:<-|->) ([^:]+): #(\S+)/);
        if (!edge || !currentNode) continue;
        if (["falsifies", "supersedes"].includes(edge[1].trim())) continue;
        const otherCase = nodeCase.get(edge[2]);
        if (!otherCase || otherCase === currentCase) continue;
        const pair = [currentCase, otherCase].sort().join("\u0000");
        pairs.set(pair, (pairs.get(pair) ?? 0) + 1);
      }
    }
  }
  const members = [...pairs.values()].filter((count) => count >= 2);
  return { count: members.length, members: members.reduce((sum, count) => sum + count, 0) };
}

function sceneIntegrityStats(scene) {
  const nodeIds = new Set(scene.nodes.map((node) => node.node_id));
  assert.equal(nodeIds.size, scene.nodes.length, "renderable scene has duplicate node ids");
  const edgeKeys = new Set();
  for (const edge of scene.edges) {
    assert.ok(nodeIds.has(edge.source_id), `edge source is missing: ${edge.source_id}`);
    assert.ok(nodeIds.has(edge.target_id), `edge target is missing: ${edge.target_id}`);
    const key = [edge.source_id, edge.target_id, edge.branch_id, edge.relation].join(String.fromCharCode(0));
    assert.ok(!edgeKeys.has(key), `duplicate renderable edge: ${key}`);
    edgeKeys.add(key);
  }
  const nodeCase = new Map(scene.nodes.map((node) => [node.node_id, node.case_id]));
  const pairs = new Map();
  for (const edge of scene.edges) {
    if (["falsifies", "supersedes", "FALSIFIES", "SUPERSEDES"].includes(edge.relation)) continue;
    const sourceCase = nodeCase.get(edge.source_id);
    const targetCase = nodeCase.get(edge.target_id);
    if (!sourceCase || !targetCase || sourceCase === targetCase) continue;
    const pair = [sourceCase, targetCase].sort().join(String.fromCharCode(0));
    pairs.set(pair, (pairs.get(pair) ?? 0) + 1);
  }
  const bundleMembers = [...pairs.values()].filter((count) => count >= 2);
  return { count: bundleMembers.length, members: bundleMembers.reduce((sum, count) => sum + count, 0) };
}

function percentileReport(page) {
  return page.evaluate(() => {
    const perf = window.__ksPerf?.report();
    if (!perf) throw new Error("window.__ksPerf is unavailable");
    window.__ksPerf.enable(false);
    return perf;
  });
}

async function waitForCompleteFrame(page, expectedNodes, expectedEdges) {
  await page.waitForFunction(
    ({ expectedNodes: nodes, expectedEdges: edges }) => {
      const report = window.__ksPerf?.report();
      return Boolean(
        report &&
          report.sampleCount >= 30 &&
          report.totalNodes === nodes &&
          report.totalEdges === edges &&
          report.visibleNodes === nodes &&
          report.visibleEdges === edges,
      );
    },
    { expectedNodes, expectedEdges },
    { timeout: 20_000 },
  );
}

async function exerciseMode(app, mode, expectedNodes, expectedEdges, expectedBundles, expectedBundleMembers) {
  const { page } = app;
  await page.locator("#view-mode-cycle-btn").hover();
  await page.locator(`[data-view-space="${mode}"]`).click();
  await page.mouse.move(330, 120);
  await page.waitForTimeout(450);
  await page.locator("#canvas-zoom-label").click();
  await page.evaluate(() => {
    window.__ksPerf.reset();
    window.__ksPerf.enable(true);
  });
  await waitForCompleteFrame(page, expectedNodes, expectedEdges);
  const perf = await percentileReport(page);
  assert.equal(perf.bundleCount, expectedBundles, `${mode} bundle count`);
  assert.equal(perf.bundleMemberCount, expectedBundleMembers, `${mode} bundle members`);
  assert.ok(perf.total.p95 > 0, `${mode} produced no frame timings`);
  await app.capture(`medium-${mode}`);

  if (mode === "3d") {
    const canvas = page.locator("#ks-canvas-overlay");
    const box = await canvas.boundingBox();
    assert.ok(box, "3D canvas overlay is missing");
    const cx = box.x + box.width * 0.5;
    const cy = box.y + box.height * 0.5;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 190, cy + 55, { steps: 8 });
    await page.mouse.up();
    await page.evaluate(() => {
      window.__ksPerf.reset();
      window.__ksPerf.enable(true);
    });
    await waitForCompleteFrame(page, expectedNodes, expectedEdges);
    const orbitPerf = await percentileReport(page);
    assert.equal(orbitPerf.bundleCount, expectedBundles);
    assert.equal(orbitPerf.bundleMemberCount, expectedBundleMembers);
    await app.capture("medium-3d-orbit");
    return { perf, orbitPerf };
  }
  return { perf };
}

let browser;
let app;
try {
  const python = process.platform === "win32" ? "python" : "python3";
  execFileSync(
    python,
    ["scripts/seed-mock-data.py", "--vault", projects, "--no-register", "--only", "proj-stress-mesh"],
    { cwd: REPO_ROOT, stdio: "inherit" },
  );
  const browserArgs = useWebgl
    ? ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"]
    : ["--disable-webgl"];
  browser = await chromium.launch({ args: browserArgs });
  app = await boot(browser, root, output);
  await app.load();
  await app.page.locator("#onboarding-skip-btn").click();
  await openFolder(app, projectDir, "auto", true);
  const snap = await submit(app, projectDir);

  // The fixture's 120 case nodes and 135 edges include intentionally folded history. The canvas scene
  // omits folded nodes while retaining falsified roots, so the render contract is checked at both tiers.
  const sourceNodeCount =
    snap.overview.active_nodes + snap.overview.falsified_nodes + snap.overview.stale_nodes;
  assert.equal(sourceNodeCount, 120, "source graph node count");
  assert.equal(snap.overview.total_edges, 135, "source graph edge count");
  assert.equal(snap.scene.nodes.length, 111, "renderable scene node count");
  assert.equal(snap.scene.edges.length, 107, "renderable scene edge count");
  assert.deepEqual(
    sceneIntegrityStats(snap.scene),
    { count: 2, members: 4 },
    "renderable scene edge integrity",
  );
  const sourceBundles = sourceBundleStats(projectDir);
  assert.deepEqual(sourceBundles, { count: 3, members: 9 }, "source graph edge bundles");

  await app.page.locator("#stage-toggle-canvas").click();
  await app.page.locator("#bitemporal-graph-canvas").waitFor();
  if (await app.page.locator('#toggle-right-drawer-btn[data-drawer-open="true"]').count()) {
    await app.page.keyboard.press("Escape");
  }
  await app.page.waitForFunction(() => document.querySelector("#ks-editor-pane").getBoundingClientRect().width < 2);

  // Three source-level bundles (9 members) include folded-history members. The active canvas scene
  // deliberately omits that history, leaving two visible bundles with four routed members.
  const expectedBundles = 2;
  const expectedBundleMembers = 4;
  const modes = {};
  modes["2d"] = await exerciseMode(
    app,
    "2d",
    snap.scene.nodes.length,
    snap.scene.edges.length,
    expectedBundles,
    expectedBundleMembers,
  );
  modes["3d"] = await exerciseMode(
    app,
    "3d",
    snap.scene.nodes.length,
    snap.scene.edges.length,
    expectedBundles,
    expectedBundleMembers,
  );
  assert.deepEqual(app.errors, []);
  const result = {
    project: "proj-stress-mesh",
    source: { nodes: sourceNodeCount, edges: snap.overview.total_edges },
    renderable: { nodes: snap.scene.nodes.length, edges: snap.scene.edges.length },
    bundles: {
      source: sourceBundles,
      renderable: { count: expectedBundles, members: expectedBundleMembers },
    },
    backend: useWebgl ? "webgl-swiftshader" : "canvas2d-fallback",
    modes,
    screenshots: ["medium-2d.png", "medium-3d.png", "medium-3d-orbit.png"],
  };
  fs.writeFileSync(path.join(output, "results.json"), JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify({ output, ...result }, null, 2));
  if (keep) {
    const pointer = path.join(root, "latest");
    fs.writeFileSync(pointer, path.basename(root) + "\n");
    fs.renameSync(pointer, path.join(base, ".latest-medium-probe"));
    console.log("Retained", root);
  }
} catch (error) {
  console.error("MEDIUM PROBE FAILED", error.stack ?? error);
  if (app && !app.page.isClosed()) {
    await app.page.screenshot({ path: path.join(output, "failure.png"), timeout: 5000 }).catch(() => {});
  }
  throw error;
} finally {
  await app?.close();
  await browser?.close();
  if (!keep) fs.rmSync(root, { recursive: true, force: true });
}
