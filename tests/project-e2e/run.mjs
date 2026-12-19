import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { REPO_ROOT } from "../agentic-e2e/harness.ts";
import manifest from "../datasets/manifest.json" with { type: "json" };
import { boot } from "./workbench.mjs";
import { report } from "./report.mjs";
import { checkRestart, importNotes, inspectTemplate } from "./scenarios.mjs";
import { generateGraphs, importArchive } from "./scale.mjs";

const flags = process.argv.slice(2).filter(arg => arg !== "--");
assert.ok(flags.every(flag => ["--keep", "--stress"].includes(flag)),
  "Usage: pnpm test:projects [--keep] [--stress]");
const keep = flags.includes("--keep");
const stress = flags.includes("--stress");
const base = keep ? path.join(REPO_ROOT, "demo-projects") : os.tmpdir();
fs.mkdirSync(base, { recursive: true });
const root = fs.realpathSync(fs.mkdtempSync(path.join(base, "ks-projects-")));
const projects = path.join(root, "projects");
const output = keep ? path.join(root, "report") : path.join(REPO_ROOT, "target/project-e2e", path.basename(root));
fs.mkdirSync(output, { recursive: true });
console.log("Report directory", output);

let browser;
let app;
let current = "notes";
const entries = [];
try {
  const python = process.platform === "win32" ? "python" : "python3";
  const ids = manifest.datasets.map(dataset => dataset.id);
  assert.ok(ids.length && ids.every(id => /^(ds|proj)-[a-z0-9-]+$/.test(id)), "Invalid template folder");
  assert.equal(new Set(ids).size, ids.length, "Duplicate template folder");
  execFileSync(python, ["scripts/seed-mock-data.py", "--vault", projects, "--no-register",
    "--only", ids.join(",")], { cwd: REPO_ROOT });
  const notes = path.join(projects, "bookshop");
  fs.cpSync(path.join(import.meta.dirname, "notes"), notes, { recursive: true });
  browser = await chromium.launch({ args: ["--disable-webgl"] });
  app = await boot(browser, root, output);
  assert.equal(app.host.snap.has_active_project, false);
  assert.deepEqual(app.host.snap.projects, []);
  await app.load();
  await app.page.locator("#onboarding-skip-btn").click();
  entries.push(await importNotes(app, notes));
  console.log("PASS", current);

  for (const dataset of manifest.datasets) {
    current = dataset.id;
    entries.push(await inspectTemplate(app, path.join(projects, current), dataset));
    console.log("PASS", current);
  }
  current = "archive";
  entries.push(await importArchive(app, path.join(projects, current)));
  console.log("PASS", current);
  for (const dataset of generateGraphs(python, projects, stress)) {
    current = dataset.id;
    console.log("Importing", current);
    app.page.setDefaultTimeout(stress ? 240_000 : 60_000);
    entries.push(await inspectTemplate(app, path.join(projects, current), dataset));
    console.log("PASS", current);
  }
  await app.close();
  app = null;
  current = "restart";
  app = await boot(browser, root, output);
  app.page.setDefaultTimeout(stress ? 240_000 : 60_000);
  await app.load();
  await checkRestart(app, entries);
  console.log("PASS", current);
  report(output, entries, keep);
  console.log("Report", path.join(output, "index.html"));
  if (keep) {
    const pointer = path.join(root, "latest");
    fs.writeFileSync(pointer, path.basename(root) + "\n");
    fs.renameSync(pointer, path.join(base, ".latest-project-test"));
    console.log("Retained", projects, "\nOpen with pnpm projects:open");
  }
} catch (error) {
  console.error("FAILED", current, app?.errors, app?.calls.slice(-10));
  fs.writeFileSync(path.join(output, "failure.json"), JSON.stringify({
    scenario: current, error: error.stack, errors: app?.errors, commands: app?.calls, completed: entries,
  }, null, 2));
  if (app && !app.page.isClosed()) {
    await app.page.screenshot({ path: path.join(output, "failure.png"), timeout: 5000 }).catch(console.error);
  }
  throw error;
} finally {
  try {
    await app?.close();
  } finally {
    await browser?.close();
    if (!keep) fs.rmSync(root, { recursive: true, force: true });
  }
}
