// Local hardware probe. Production JS is instrumented in memory only. No
// profiling API, flags or benchmark fixtures are added to the desktop app.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { DESKTOP_DIR, REPO_ROOT } from "../agentic-e2e/harness.ts";
import { summarizeWebgl } from "./webglMetrics.mjs";
import { boot } from "./workbench.mjs";
import { openFolder, submit } from "./scenarios.mjs";
import { camera, compact, installProbe, prepare, run } from "./webglPage.mjs";
import { installLifecycle, lifecycle } from "./webglLifecycle.mjs";

const checkLifecycle = process.argv.includes("--lifecycle");
const drawerOnly = process.argv.includes("--drawer-open");
function instrument(source) {
  // Fail explicitly if the production build changes a probe point.
  const hooks = [
    [/const sortedModels = primarySandboxEntries;/g, "window.lab.all = primarySandboxEntries;"],
    [/window\.__ksPerf = api;/g, "(" + installProbe.toString() + ")();"],
    [/hooks\d*\.onSnapshotApplied\(snapshot, command\d*\);/g, "window.lab?.afterApply?.();"],
  ];
  if (checkLifecycle) {
    hooks[0][1] += "window.lab.onScene();";
    hooks[1][1] += "(" + installLifecycle.toString() + ")();";
  }
  for (const [pattern, probe] of hooks) {
    assert.equal(source.match(pattern)?.length, 1, "missing or ambiguous WebGL probe point " + pattern);
    source = source.replace(pattern, (line) => line + probe);
  }
  return source;
}

const dist = process.env.KS_WEBGL_DIST || path.join(DESKTOP_DIR, "dist");
const source = fs.readFileSync(path.join(dist, "workbench-bundle.js"), "utf8");
const bundle = instrument(source);
const hash = createHash("sha256").update(source).digest("hex");
const parent = path.join(REPO_ROOT, "target/project-e2e");
fs.mkdirSync(parent, { recursive: true });
const output = fs.mkdtempSync(path.join(parent, "webgl-"));
console.log("Results", output);
const browser = await chromium.launch({
  channel: "chromium",
  args: ["--enable-gpu", ...(process.platform === "darwin" ? ["--use-gl=angle", "--use-angle=metal"] : [])],
});
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ks-webgl-")));
const results = [];
function report(group, result) {
  const { frames, start } = result;
  const gaps = frames.map((time, i) => time - (frames[i - 1] ?? start)).sort((a, b) => a - b);
  result.p95 = gaps[Math.ceil(gaps.length * 0.95) - 1];
  group.runs.push(result);
  fs.writeFileSync(path.join(output, "samples.json"), JSON.stringify(results));
  console.log(
    group.n,
    group.opened ? "open" : "closed",
    result.mode,
    result.fps.toFixed(1),
    result.p95?.toFixed(1),
    result.correct,
  );
  assert.equal(result.n, group.n);
  assert.ok(result.frames.length > 0 && result.bad.length === 0, "Incomplete drawing. See " + output);
}

async function exercise(n, opened, data) {
  const name = n + (opened ? "-open" : "-closed");
  const home = path.join(root, name);
  fs.mkdirSync(home);
  const app = await boot(browser, home, output, dist);
  const { page } = app;
  try {
    page.setDefaultTimeout(45000);
    page.on("pageerror", (error) => console.error(error));
    await page.route("https://keystave.test/workbench-bundle.js", (route) =>
      route.fulfill({ body: bundle, contentType: "application/javascript" }),
    );
    await app.load();
    await page.locator("#onboarding-skip-btn").click();
    await openFolder(app, data, "auto", true);
    const snap = await submit(app, data);
    assert.equal(snap.scene.nodes.length, n);
    assert.equal(snap.scene.edges.length, n * 2);
    await page.locator("#stage-toggle-canvas").click();
    await page.locator("#bitemporal-graph-canvas").waitFor();
    if (await page.locator('#toggle-right-drawer-btn[data-drawer-open="true"]').count())
      await page.keyboard.press("Escape");
    await page.waitForFunction(
      () => document.querySelector("#ks-editor-pane").getBoundingClientRect().width < 2,
    );
    await page.locator("#view-mode-cycle-btn").hover();
    await page.locator('[data-view-space="3d"]').click();
    await page.mouse.move(10, 10);
    await page.waitForFunction(
      () =>
        window.lab.w.activeViewPreset.startsWith("3d_space") &&
        window.lab.w.volumetric3DMix > 0.99 &&
        window.lab.all?.length > 0,
    );
    if (opened) await page.evaluate(() => window.lab.drawer());
    await page.waitForTimeout(900);
    await page.evaluate(() => window.lab.fit());
    await page.waitForTimeout(1400);
    const pose = await page.evaluate(compact);
    await page.waitForTimeout(1800);
    const meta = await page.evaluate(prepare);
    assert.ok(
      meta.gpu && !/SwiftShader|llvmpipe|software|lavapipe/i.test(meta.gpu),
      "Requires hardware WebGL2, got " + meta.gpu,
    );
    assert.equal(meta.count, n);
    assert.equal(meta.wires, n * 2);
    assert.equal(meta.state === "expanded", opened);
    const group = { hash, browser: browser.version(), n, opened, pose, meta, runs: [] };
    results.push(group);
    await page.waitForFunction(() => !window.lab.w.pendingWorkerLayoutKey);
    await page.waitForTimeout(1600);
    await page.screenshot({ path: path.join(output, name + ".png") });
    for (const [mode, count] of [
      ["first", 1],
      ["same", 1],
      ["cross", 1],
      ["rapid", 6],
      ["race", 3],
    ]) {
      for (let i = 0; i < count; i++) {
        const interval = [75, 100, 125][i % 3];
        const result = await page.evaluate(run, { N: n, mode, opened, index: i, interval });
        const reply = await app.host.dispatch("snapshot_state", {}, snap.revisions);
        result.final.hostPath = (reply.snapshot ?? reply).active_file_path;
        result.correct &&= result.final.hostPath === result.picks.at(-1).file;
        result.correct &&= Number.isFinite(opened ? result.picks.at(-1).line : result.picks.at(-1).active);
        report(group, result);
      }
    }
    if (!opened) {
      await page.evaluate(() => window.lab.reset());
      for (const mode of ["orbit", "zoom"]) {
        await page.waitForTimeout(1800);
        report(group, await page.evaluate(camera, mode));
      }
    }
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
}

try {
  const data = new Map();
  for (const n of [1000, 3000, 10000]) {
    const preset = "stress-" + n / 1000 + "k";
    execFileSync(
      process.platform === "win32" ? "python" : "python3",
      [
        "scripts/gen-stress-project.py",
        "--preset",
        preset,
        // The generator adds three visible principles to the requested case nodes.
        "--nodes",
        String(n - 3),
        "--vault",
        root,
        "--seed",
        "42",
        "--no-register",
        "--unfolded",
        "--json",
      ],
      { cwd: REPO_ROOT },
    );
    data.set(n, path.join(root, "proj-" + preset));
  }
  if (checkLifecycle) {
    await lifecycle({ browser, root, output, dist, bundle, hash, data });
  } else {
    for (const [n, dir] of data) {
      if (!drawerOnly) await exercise(n, false, dir);
      await exercise(n, true, dir);
    }
    const metrics = summarizeWebgl(results);
    fs.writeFileSync(path.join(output, "metrics.json"), JSON.stringify(metrics, null, 2));
    console.table(metrics);
    assert.ok(
      results.every((group) => group.runs.every((run) => run.correct)),
      "Wrong final selection. See " + output,
    );
  }
} finally {
  await browser.close();
  fs.rmSync(root, { recursive: true, force: true });
}
