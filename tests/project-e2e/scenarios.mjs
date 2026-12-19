import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const switcher = '.ks-custom-select[data-select-for="project-select"] .ks-custom-select-btn';
const editor = "#cm6-editor-host .cm-content";
const notesFile = "夜读会筹备.md";
const followUp = "确认试办时段为周五 19:30 至 21:00，首场限 18 人。";
const read = (dir, file) => fs.readFileSync(path.join(dir, file), "utf8");
const docTitle = (rel) => '#active-tab-filename[title$="/' + rel + '"]';

async function openFolder(app, dir, kind, first = false) {
  const { page } = app;
  if (first) {
    await page.locator("#empty-workspace-open-btn").click();
  } else {
    await page.locator(switcher).click();
    await page.locator("#new-project-btn").click();
  }
  app.pick(dir);
  await page.locator("#new-proj-repick-btn").click();
  await page.locator('#new-proj-detect-banner[data-detect-state="' + kind + '"]').waitFor();
}

async function submit({ page, host, calls, errors }, dir) {
  await page.locator("#create-project-submit-btn").click();
  await page.locator("#create-project-modal").waitFor({ state: "hidden" });
  await page.locator('#agent-panel-view[data-byok-ready="false"] #agent-byok-hijack-view').waitFor();
  const snap = await host.dispatch("snapshot_state", {});
  assert.deepEqual(errors, []);
  assert.equal(fs.realpathSync.native(snap.active_project_root), fs.realpathSync.native(dir));
  assert.equal(snap.active_branch_id, "main");
  assert.equal(snap.read_only_newer_format, false);
  assert.equal(await page.locator("#project-select").inputValue(), snap.active_project_id);
  assert.equal(await page.locator('#agent-context-bar [data-ctx-key^="node:"]').count(), 0,
    "Previous project selection still attached to the new project");
  assert.deepEqual(calls.filter(c => c.endsWith("project_directory")).slice(-2),
    ["inspect_project_directory", "open_or_init_project_directory"]);
  return snap;
}

async function expand(page, selector, label) {
  const row = page.locator(selector);
  if (await row.getAttribute("data-folder-collapsed") === "true") await row.locator(label).click();
}

async function openSource(page, filename) {
  const rel = "sources/" + filename;
  await page.locator('.tree-item[data-rel-path="' + rel + '"] .tree-title').click();
  await page.locator(docTitle(rel)).waitFor();
  await page.locator('[data-doc-readonly="false"] .cm-content').waitFor();
}

export async function importNotes(app, dir) {
  const { page } = app;
  const original = read(dir, notesFile);
  await openFolder(app, dir, "existing_notes", true);
  await page.locator('[data-proj-theme-tab="creative"]').click();
  await page.locator('[data-proj-mode-card="knowledge_inquiry"]').click();
  const name = "河畔书店 · 夜读会筹备";
  await page.locator("#new-proj-name").fill(name);
  await page.locator("#new-proj-desc").fill("从三份访谈与筹备笔记开始，梳理试办时间和人数限制。");
  const snap = await submit(app, dir);
  assert.equal(snap.overview.active_mode, "knowledge_inquiry");
  assert.equal(snap.overview.total_cases, 0);
  assert.equal(snap.overview.source_inventory.unextracted_sources, 3);
  assert.equal(fs.existsSync(path.join(dir, ".keystave/cases/01-kickoff.md")), false);
  assert.equal(read(dir, notesFile), original);
  await expand(page, '[data-folder-tier="sources"]', ".tree-folder-left");
  await expand(page, '[data-source-subdir="访谈"]', ".tree-subfolder-left");
  await openSource(page, "访谈/店员交接.txt");
  await page.locator(editor).getByText("18 把椅子", { exact: false }).waitFor();
  await openSource(page, "访谈/读者回访.markdown");
  await page.locator(editor).getByText("过桥的末班车", { exact: false }).waitFor();
  await openSource(page, notesFile);
  await page.locator(editor).focus();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText(followUp);
  // A real CodeMirror edit must make the full round trip, including unchanged frontmatter.
  const until = Date.now() + 10_000;
  while (Date.now() < until && !app.calls.includes("save_markdown_file")) await delay(50);
  assert.equal(read(dir, notesFile), original + followUp);
  assert.ok(app.calls.includes("save_markdown_file"));
  await app.capture("notes-editor");
  return { id: snap.active_project_id, name, mode: snap.overview.active_mode };
}

async function checkFileTree(page, snap) {
  for (const tier of ["cases", "principles", "sources"]) {
    await expand(page, '[data-folder-tier="' + tier + '"]', ".tree-folder-left");
  }
  const rows = await page.locator("#vault-file-list .tree-item").evaluateAll(items =>
    Object.fromEntries(items.map(el => [el.dataset.relPath, el.querySelector(".tree-node-count").textContent])));
  const menu = await page.locator("#scope-droplist-docs-scroll [data-scope-doc-path]").evaluateAll(items =>
    Object.fromEntries(items.map(el => [el.dataset.scopeDocPath, el.querySelector(".ks-scope-doc-count").textContent])));
  assert.deepEqual(Object.keys(rows).sort(), snap.vault_files.map(f => f.rel_path).sort());
  for (const file of snap.vault_files.filter(f => f.kind !== "source")) {
    const count = snap.scene.nodes.filter(n =>
      n.branch_id === "main" && n.tier === file.kind && n.case_id === file.id).length;
    assert.equal(rows[file.rel_path], String(count), file.rel_path);
    assert.equal(menu[file.rel_path], count + "N", file.rel_path);
  }
}

async function checkCanvas(app, snap) {
  const { page } = app;
  await page.locator("#stage-toggle-canvas").click();
  await page.locator("#bitemporal-graph-canvas").waitFor();
  if (await page.locator('#toggle-right-drawer-btn[data-drawer-open="true"]').count()) {
    await page.keyboard.press("Escape");
  }
  await page.waitForFunction(() => document.querySelector("#ks-editor-pane").getBoundingClientRect().width < 2);
  await page.locator("#view-mode-cycle-btn").hover();
  await page.locator('[data-view-space="2d"]').click();
  await page.mouse.move(330, 120);
  await page.locator("#canvas-zoom-label").click();
  await page.evaluate(() => { window.__ksPerf.reset(); window.__ksPerf.enable(true); });
  await page.waitForFunction(([nodes, edges]) => {
    const p = window.__ksPerf.report();
    return p.sampleCount >= 25 && p.totalNodes === nodes && p.totalEdges === edges &&
      p.visibleNodes > 0 && p.visibleEdges > 0;
  }, [snap.scene.nodes.length, snap.scene.edges.length]);
  await page.evaluate(() => window.__ksPerf.enable(false));
  const canvas = page.locator("#ks-canvas-overlay");
  await canvas.waitFor();
  const inkPixels = await canvas.evaluate(el => {
    const rect = el.getBoundingClientRect();
    if (rect.width < 600 || rect.height < 400 || getComputedStyle(el).opacity === "0") return 0;
    const ctx = el.getContext("2d");
    const pixels = ctx.getImageData(0, 0, el.width, el.height).data;
    let ink = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      // Count foreground marks on the dark 2D board, excluding the faint grid.
      if (pixels[i + 3] > 100 && Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) > 85) ink++;
    }
    return ink;
  });
  assert.ok(inkPixels > 50, "Missing canvas foreground: " + inkPixels);
  await app.capture(snap.active_project_id + "-canvas");
}

async function checkEntity({ page, host }) {
  await page.locator("#ribbon-entities-btn").click();
  const item = page.locator("#sidebar-entity-list [data-entity]").first();
  const entity = await item.getAttribute("data-entity");
  await item.press("Enter");
  await page.locator("#ks-entity-filter-clear-btn").waitFor();
  assert.equal((await host.dispatch("snapshot_state", {})).highlighted_entity, entity);
  await page.locator("#ks-entity-filter-clear-btn").click();
  await page.locator("#ks-entity-filter-pill").waitFor({ state: "hidden" });
  assert.equal((await host.dispatch("snapshot_state", {})).highlighted_entity, null);
  await page.locator("#ribbon-docs-btn").click();
}

export async function inspectTemplate(app, dir, { id, mode, expected, sample }) {
  const { page } = app;
  const { name } = JSON.parse(read(dir, ".keystave/project.json"));
  await openFolder(app, dir, "existing_project");
  const snap = await submit(app, dir);
  assert.equal(snap.active_project_id, id);
  assert.equal(snap.active_mode_schema.id, mode);
  assert.equal(snap.overview.active_mode, mode);
  for (const [key, count] of Object.entries(expected)) {
    if (key === "source_files") assert.equal(snap.overview.source_inventory.total_sources, count);
    else if (key === "unclassified_kinds") assert.deepEqual(snap.overview[key] ?? [], count);
    else assert.equal(snap.overview[key], count, key);
  }
  assert.ok((await page.locator(switcher).innerText()).includes(name));
  await checkFileTree(page, snap);
  await checkCanvas(app, snap);
  if (id.startsWith("proj-")) await checkEntity(app);
  await page.locator("#sidebar-chronicle-toggle-btn").click();
  const node = snap.scene.nodes.find(n => n.node_id === sample.node_id);
  assert.ok(node?.sources.length, "Missing cited node " + sample.node_id);
  const row = page.locator('.chronicle-node-item[data-clean-id="' + node.node_id + '"]');
  await row.click();
  const doc = await row.getAttribute("data-rel-path");
  assert.equal(doc, snap.vault_files.find(f => f.kind === "case" && f.id === node.case_id).rel_path);
  const detail = page.locator('#ks-node-detail-inspector[data-open="true"][data-node-id="' + node.node_id + '"]');
  await detail.waitFor();
  await page.locator(docTitle(doc)).waitFor({ state: "attached" });
  const source = node.sources[0].split("#")[0];
  await detail.locator("[data-nd-source]").first().click();
  await page.locator(docTitle(source)).waitFor();
  const back = page.locator('#source-return-case-btn[title="' + doc + '"]');
  await back.waitFor();
  await page.locator(".cm-ks-ai-woven-line").filter({ hasText: sample.excerpt }).first().waitFor();
  await app.capture(id + "-source");
  await back.click();
  await page.locator(docTitle(doc)).waitFor();
  await page.locator('#source-manuscript-bar[data-structured-readonly="true"]').waitFor();
  await page.locator('[data-doc-readonly="true"] .cm-content').waitFor();
  await page.locator("#sidebar-chronicle-toggle-btn").click();
  await page.locator("#stage-toggle-agent").click();
  await page.locator('#agent-context-bar [data-ctx-key="node:' + node.node_id + '"]').waitFor({ state: "attached" });
  assert.deepEqual(app.errors, []);
  const pending = snap.overview.source_inventory.recent_unextracted?.[0]?.rel_path;
  return { id, name, mode, doc, source, sample, expected, pending };
}

export async function checkRestart({ page, host, errors, calls }, entries) {
  const ids = entries.map(e => e.id);
  assert.deepEqual(host.snap.projects.map(p => p.project_id).sort(), [...ids].sort());
  assert.equal(host.snap.active_project_id, ids.at(-1));
  for (const entry of [entries[0], entries.find(e => e.id === "proj-atlas-growth")]) {
    await page.locator(switcher).click();
    const menu = page.locator("#ks-custom-select-portal");
    await menu.locator(".ks-cs-search-input").fill(entry.name);
    await menu.locator('[data-opt-value="' + entry.id + '"]').click();
    if (entry === entries[0]) {
      await openSource(page, notesFile);
      await page.locator(editor).getByText(followUp).waitFor();
    } else {
      await page.locator('.tree-item[data-rel-path="' + entry.source + '"]').waitFor();
      assert.equal(await page.locator(editor).getByText(followUp).count(), 0);
    }
    const snap = await host.dispatch("snapshot_state", {});
    assert.equal(snap.active_project_id, entry.id);
    assert.equal(snap.active_mode_schema.id, entry.mode);
  }
  assert.equal(calls.filter(c => c === "switch_project").length, 2);
  assert.deepEqual(errors, []);
}
