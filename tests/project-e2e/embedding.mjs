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
const guide = '[data-onboarding-panel="search"]';
const summary = '[data-onboarding-panel="ready"] [data-onboarding-edit-section="search"]';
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

async function openSearch(cached = false) {
  // The MCP track requires neither an active project nor a chat provider.
  await page.locator('[data-onboarding-track="mcp"]').click();
  await page.locator("#onboarding-step1-next-btn").click();
  await page.locator("#onboarding-step2-primary-btn").click();
  await page.locator(guide + ' [data-embedding-action="' + (cached ? "cached" : "download") + '"]:enabled').waitFor();
  assert.equal(await page.locator(guide + " [data-embedding-action]").count(), 2);
  assert.equal(await page.locator("#onboarding-step-counter").textContent(), "03 / 04");
  if (cached) return;
  const copy = await page.locator(guide).innerText();
  assert.match(copy, /53 MiB/);
  assert.match(copy, /72 MiB/);
  assert.doesNotMatch(copy, /E5|模型|向量|ZIP|Ollama|OpenAI/i);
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
  await page.locator(summary).filter({ hasText: choice === "builtin" ? "已在本机开启" : "仅关键词" }).waitFor();
  assert.equal(await page.locator("#onboarding-step-counter").textContent(), "04 / 04");
  assert.equal(await page.locator('[data-onboarding-panel="ready"] [data-embedding-action]').count(), 0);
  const state = plugins();
  assert.equal(state.enabled_map[id], choice === "builtin");
  assert.equal(state.settings[id].setupChoice, choice);
  assert.equal(state.settings[id].provider, "builtin");
  assert.ok(!state.settings[id].indexSources);
  assert.ok(!state.settings[id].indexLocalSources);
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

  // Open the exact plugin card, keep search optional and reflect changes back in the guide.
  await start("custom");
  await openSearch();
  const customize = page.locator("#onboarding-search-customize-btn");
  const provider = page.locator('[data-plugin-setting-plugin="ext.semantic-recall"][data-plugin-setting-key="provider"]');
  await customize.click();
  await provider.waitFor();
  await app.capture("06-plugins");
  assert.ok(await provider.evaluate(el => el === document.activeElement));
  await provider.selectOption("ollama");
  await page.keyboard.press("Escape");
  await page.locator("#ks-settings-modal").waitFor({ state: "hidden" });
  await page.locator(guide).filter({ hasText: "自定义搜索服务尚未开启" }).waitFor();
  assert.ok(!plugins().enabled_map[id]);
  await customize.click();
  await page.locator('[data-plugin-toggle="ext.semantic-recall"][aria-pressed="false"]').click();
  await page.locator('[data-plugin-toggle="ext.semantic-recall"][aria-pressed="true"]').waitFor();
  await page.keyboard.press("Escape");
  await action("continue").click();
  await page.locator(summary).filter({ hasText: "使用自定义服务" }).waitFor();
  assert.equal(plugins().settings[id].provider, "ollama");
  assert.ok(plugins().enabled_map[id]);
  await checkModel("missing", false);
  assert.deepEqual(mirror.requests, []);

  await start("defer");
  await openSearch();
  await app.capture("01-choice");
  await action("later").click();
  await page.locator(summary).filter({ hasText: "仅关键词" }).waitFor();
  await app.capture("02-summary");
  assert.equal(plugins().settings[id].setupChoice, "later");
  assert.ok(!plugins().enabled_map[id]);
  await checkModel("missing", false);

  // Advanced installation stays in Settings. Reopening the guide uses the cached model.
  await page.locator("#onboarding-finish-btn").click();
  await page.locator("#ribbon-settings-btn").click();
  await page.locator('[data-settings-tab="plugins"]').click();
  await page.locator('#settings-plugins-section [data-embedding-action="import"]').click();
  await page.locator('#settings-plugins-section [data-embedding-model-state="ready"]').waitFor();
  assert.ok(!plugins().enabled_map[id]);
  await checkModel("ready", false);
  await page.locator('[data-settings-tab="about"]').click();
  await page.locator("#settings-open-onboarding-btn").click();
  await openSearch(true);
  await action("cached").click();
  await checkChoice("builtin", false);
  await app.capture("03-imported");
  await page.locator("#onboarding-finish-btn").click();
  const vault = path.join(root, "Notes");
  fs.mkdirSync(vault);
  await openFolder(app, vault, "empty_dir", true);
  await submit(app, vault);
  await checkRecall();
  await start("defer");
  await checkRecall();
  await checkModel("ready", false);
  assert.deepEqual(mirror.requests, []);

  await start("download");
  await page.setViewportSize({ width: 1024, height: 700 });
  await openSearch();
  await app.capture("04-compact");
  await page.locator("#onboarding-lang-toggle-btn").click();
  await app.capture("05-english");
  assert.doesNotMatch(await page.locator(guide).innerText(), /E5|embedding|model|ZIP|Ollama|OpenAI/i);
  await page.locator("#onboarding-lang-toggle-btn").click();
  assert.deepEqual(mirror.requests, []);
  mirror.setMode("hold");
  await action("download").click();
  await page.locator(summary).filter({ hasText: "后台下载" }).waitFor();
  assert.ok(await page.locator("#onboarding-finish-btn").isEnabled());
  mirror.setMode("ready");
  await checkChoice("builtin", true);
  assert.deepEqual(mirror.requests, [packageName]);
  await page.locator(summary).click();
  await action("keywords").click();
  await checkChoice("keywords", false);
  await page.locator("#onboarding-step4-back-btn").click();
  await action("cached").click();
  await checkChoice("builtin", false);
  assert.deepEqual(mirror.requests, [packageName]);
  console.log("MCP onboarding: skip, custom provider, defer, offline import, restart, download, keywords and cached E5 passed");
} catch (error) {
  console.error("Failure", app?.errors, app?.calls.slice(-15), mirror.requests);
  if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, "failure.png") }).catch(() => {});
  throw error;
} finally {
  mirror.setMode("offline");
  await app?.close();
  await mirror.close();
  await browser.close();
  fs.rmSync(base, { recursive: true, force: true });
}
