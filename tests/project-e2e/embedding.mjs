// First run with the production bundle, isolated host homes and the release ZIP.
// The only download origin available to the debug host is the loopback fixture.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { REPO_ROOT } from "../agentic-e2e/harness.ts";
import { modelDirectory, modelFiles, modelPackage, packageName, startModelMirror } from "../agentic-e2e/organizerModel.ts";
import { openFolder, submit } from "./scenarios.mjs";
import { boot } from "./workbench.mjs";

const output = path.join(REPO_ROOT, "target", "embedding-e2e");
fs.mkdirSync(output, { recursive: true });
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ks-embedding-")));
const browser = await chromium.launch({ args: ["--disable-webgl"] });
const mirror = await startModelMirror();
const id = "ext.semantic-recall";
let app, page, root;
const guide = '[data-onboarding-panel="ready"]';
const action = name => page.locator(guide + ' [data-embedding-action="' + name + '"]');
const homeFile = name => path.join(root, "ks-home", name);
const plugins = () => JSON.parse(fs.readFileSync(homeFile("plugins.json"), "utf8"));

async function start(profile) {
  if (app) {
    assert.deepEqual(app.errors, []);
    await app.close();
  }
  root = path.join(base, profile);
  fs.mkdirSync(root, { recursive: true });
  app = await boot(browser, root, output, undefined, { modelPackage: modelPackage(), modelOrigin: mirror.origin });
  page = app.page;
  await app.load();
}

async function ready() {
  // The MCP track requires neither an active project nor a chat provider.
  await page.locator('[data-onboarding-track="mcp"]').click();
  await page.locator("#onboarding-step1-next-btn").click();
  await page.locator("#onboarding-step2-primary-btn").click();
  await action("import").waitFor();
  const copy = await page.locator(guide).innerText();
  assert.match(copy, /53 MiB/);
  assert.match(copy, /72 MiB/);
  await checkModel("missing", false);
}

async function checkModel(model, allowed) {
  const status = await app.host.dispatch("embedding_model", { action: "status" });
  assert.equal(status.model, model);
  assert.equal(status.allowed, allowed);
  assert.equal(fs.existsSync(homeFile("model-download-consent")), allowed);
  for (const file of modelFiles) {
    assert.equal(fs.existsSync(path.join(modelDirectory(root), file)), model === "ready");
  }
}

async function checkChoice(choice, allowed) {
  await page.locator('[data-embedding-choice="' + choice + '"] [data-embedding-action="service"]:enabled').waitFor();
  const state = plugins();
  assert.equal(state.enabled_map[id], choice === "builtin");
  assert.equal(state.settings[id].setupChoice, choice);
  assert.equal(state.settings[id].provider, "builtin");
  assert.ok(!state.settings[id].indexSources);
  await checkModel("ready", allowed);
  assert.deepEqual(app.errors, []);
}

async function checkRecall() {
  await app.host.ipc("snapshot_state");
  const status = (await app.host.ipc("semantic_recall_status")).result;
  assert.equal(status.enabled, true);
  assert.equal(status.provider, "builtin");
  assert.equal(status.model_state, "ready");
}

try {
  await start("skip");
  await page.locator("#onboarding-skip-btn").click();
  await page.locator("#empty-workspace-open-btn").waitFor();
  await checkModel("missing", false);
  assert.ok(!fs.existsSync(homeFile("plugins.json")) || !plugins().enabled_map[id]);

  await start("defer");
  await ready();
  await app.capture("01-choice");
  await action("later").click();
  await page.locator('[data-embedding-choice="later"]').waitFor();
  await action("service").click();
  await page.locator('[data-plugin-toggle="ext.semantic-recall"][aria-pressed="false"]').waitFor();
  await app.capture("02-settings");
  assert.equal(plugins().settings[id].setupChoice, "later");
  await checkModel("missing", false);

  await start("import");
  await ready();
  await action("import").click();
  await checkChoice("builtin", false);
  await app.capture("03-imported");
  await page.locator("#onboarding-finish-btn").click();
  const vault = path.join(root, "Notes");
  fs.mkdirSync(vault);
  await openFolder(app, vault, "empty_dir", true);
  await submit(app, vault);
  await checkRecall();
  await start("import");
  await checkRecall();
  await checkModel("ready", false);
  assert.deepEqual(mirror.requests, []);

  await start("download");
  await page.setViewportSize({ width: 1024, height: 700 });
  await ready();
  await app.capture("04-compact");
  assert.deepEqual(mirror.requests, []);
  await action("download").click();
  await checkChoice("builtin", true);
  assert.deepEqual(mirror.requests, [packageName]);
  await action("keywords").click();
  await checkChoice("keywords", false);
  await action("cached").click();
  await checkChoice("builtin", false);
  assert.deepEqual(mirror.requests, [packageName]);
  console.log("MCP onboarding: skip, defer, settings, offline import, restart, download, keywords and cached E5 passed");
} catch (error) {
  console.error("Failure", app?.errors, app?.calls.slice(-15), mirror.requests);
  if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, "failure.png") }).catch(() => {});
  throw error;
} finally {
  await app?.close();
  await mirror.close();
  await browser.close();
  fs.rmSync(base, { recursive: true, force: true });
}
