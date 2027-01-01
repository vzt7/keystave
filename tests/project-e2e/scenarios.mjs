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

/**
 * Resolves the folder-detection state before opening a test project.
 * Raw dataset fixtures are notes folders until seed-mock-data.py initializes them.
 */
export function detectStateForDirectory(dir) {
  const ksDir = path.join(dir, ".keystave");
  if (
    fs.existsSync(path.join(ksDir, "project.json")) &&
    fs.existsSync(path.join(ksDir, "cases")) &&
    fs.existsSync(path.join(ksDir, "principles"))
  ) {
    return "existing_project";
  }
  const sourcesDir = path.join(dir, "sources");
  if (fs.existsSync(sourcesDir) && fs.readdirSync(sourcesDir).length > 0) return "existing_notes";
  return "empty_dir";
}

export async function openFolder(app, dir, kind, first = false) {
  const { page } = app;
  if (first) {
    await page.locator("#empty-workspace-open-btn").click();
  } else {
    await page.locator(switcher).click();
    await page.locator("#new-project-btn").click();
  }
  app.pick(dir);
  await page.locator("#new-proj-repick-btn").click();
  const expected = kind === "auto" ? detectStateForDirectory(dir) : kind;
  const banner = page.locator("#new-proj-detect-banner");
  try {
    // The banner is visible while the host is still inspecting the selected directory.
    await page.locator('#new-proj-detect-banner:not([data-detect-state="checking"])').waitFor({ state: "visible" });
  } catch (error) {
    const state = await banner.getAttribute("data-detect-state").catch(() => null);
    const pathText = await page.locator("#new-proj-path-display").textContent().catch(() => null);
    throw new Error(
      `Project directory inspection did not render a detection banner for ${dir} ` +
        `(expected ${expected}, actual ${state ?? "none"}, path ${pathText ?? "unknown"}): ${error.message}`,
    );
  }
  const actual = await banner.getAttribute("data-detect-state");
  if (actual !== expected) {
    throw new Error(`Project directory detection mismatch for ${dir}: expected ${expected}, got ${actual}`);
  }
  return actual;
}

export async function submit({ page, host, calls, errors }, dir) {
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

export async function expand(page, selector, label) {
  const row = page.locator(selector);
  if (await row.getAttribute("data-folder-collapsed") === "true") await row.locator(label).click();
}

export async function openSource(page, filename) {
  const rel = "sources/" + filename;
  await page.locator('.tree-item[data-rel-path="' + rel + '"] .tree-title').click();
  await page.locator(docTitle(rel)).waitFor();
  await page.locator('[data-doc-readonly="false"] .cm-content').waitFor();
}

export async function importNotes(app, dir) {
  const { page } = app;
  const original = read(dir, notesFile);
  await openFolder(app, dir, "existing_notes", true);
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 580 });
  await page.locator('[data-proj-theme-tab="strategy"]').click();
  const modes = page.locator("#new-proj-mode-cards [role=radio]");
  assert.equal(await modes.count(), 2);
  const clipped = await page.locator(
    ".ks-proj-theme-tab-label, .ks-proj-mode-title, .ks-mode-chain-row",
  ).evaluateAll(labels => labels.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.textContent));
  assert.deepEqual(clipped, [], "All project modes and their example chains fit at high zoom");
  await modes.first().press("ArrowDown");
  assert.equal(await modes.last().getAttribute("aria-checked"), "true");
  await page.setViewportSize(viewport);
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
  await page.locator("#stage-toggle-canvas").click();
  const guide = page.locator("#canvas-empty-guide");
  await guide.getByRole("button", { name: "查看待提炼笔记" }).click();
  assert.equal(await guide.getByRole("heading").innerText(), "3 篇笔记待提炼");
  const review = page.locator("#canvas-note-review");
  await review.getByRole("button", { name: "复制 MCP 指令" }).waitFor();
  assert.equal(await review.locator("input:checked").count(), 3);
  const firstNote = review.getByRole("checkbox").first();
  await firstNote.press("Space");
  assert.equal(await review.locator("input:checked").count(), 2);
  await guide.getByRole("button", { name: "查看待提炼笔记" }).click();
  assert.equal(await review.locator("input:checked").count(), 2);
  assert.equal(await firstNote.isChecked(), false);
  assert.ok(await firstNote.evaluate(el => el === document.activeElement));
  for (const checkbox of await review.getByRole("checkbox").all()) await checkbox.uncheck();
  assert.ok(await review.getByRole("button", { name: "复制 MCP 指令" }).isDisabled());
  await page.locator("#stage-toggle-agent").click();
  await page.locator("#agent-byok-hijack-view").waitFor();
  assert.equal(await review.locator("input").count(), 0);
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
  return { id: snap.active_project_id, name, mode: snap.overview.active_mode, folder: "bookshop" };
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
  const counts = new Map();
  for (const node of snap.scene.nodes) {
    if (node.branch_id !== "main") continue;
    const key = node.tier + "/" + node.case_id;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const docs = snap.vault_files.filter(f => f.kind !== "source");
  assert.equal(Object.keys(menu).length, Math.min(40, docs.length));
  for (const [index, file] of docs.entries()) {
    const count = counts.get(file.kind + "/" + file.id) ?? 0;
    assert.equal(rows[file.rel_path], String(count), file.rel_path);
    if (index < 40) assert.equal(menu[file.rel_path], count + " 个节点", file.rel_path);
  }
}

async function checkCanvas(app, snap, stress) {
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
  const expected = [snap.scene.nodes.length, snap.scene.edges.length];
  await page.waitForFunction(([nodes, edges]) => {
    const p = window.__ksPerf.report();
    return p.sampleCount >= 25 && p.totalNodes === nodes && p.totalEdges === edges &&
      p.visibleNodes > 0 && p.visibleEdges > 0;
  }, expected);
  if (stress) {
    // Measure an actual interaction after warm-up, separate from import and first layout.
    await page.mouse.move(850, 450);
    await page.evaluate(() => window.__ksPerf.reset());
    for (const dy of [-120, -120, 120, 120]) await page.mouse.wheel(0, dy);
    await page.waitForFunction(() => window.__ksPerf.report().sampleCount >= 60);
  }
  const perf = await page.evaluate(() => {
    const p = window.__ksPerf.report();
    window.__ksPerf.enable(false);
    return p;
  });
  assert.deepEqual([perf.totalNodes, perf.totalEdges], expected);
  assert.ok(perf.visibleNodes && perf.visibleEdges && perf.total.p95 > 0);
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
  return perf;
}

async function checkTimelineNotification(page) {
  await page.locator("#bottom-dock-tab-timeline").hover();
  await page.locator("#timeline-prev-btn").click();
  const live = page.locator("#timeline-return-live");
  await live.waitFor();
  const toast = page.locator('[data-slot="toast"]').filter({ hasText: "TIMELINE" }).first();
  await toast.waitFor();
  // Playwright click alone would retry until the obstructing toast timed out.
  await page.waitForFunction(() => {
    const active = [...document.querySelectorAll('[data-slot="toast"]')].find(el => el.textContent.includes("TIMELINE"));
    return active && getComputedStyle(active).opacity === "1";
  });
  for (const selector of ["#timeline-return-live", "#canvas-zoom-label"]) {
    assert.ok(await page.locator(selector).evaluate(el => {
      const rect = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    }), selector + " is covered while the date notification is visible");
  }
  const zoom = await page.locator("#canvas-zoom-hud").boundingBox();
  const notice = await toast.boundingBox();
  assert.ok(notice.y + notice.height < zoom.y, "Timeline notification must clear the zoom controls");
  await live.click();
  await live.waitFor({ state: "hidden" });
  await page.keyboard.press("Escape");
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

export async function inspectTemplate(app, dir, { id, mode, expected, sample, stress }) {
  const { page } = app;
  const { name } = JSON.parse(read(dir, ".keystave/project.json"));
  await openFolder(app, dir, "existing_project");
  const start = performance.now();
  const snap = await submit(app, dir);
  const openMs = Math.round(performance.now() - start);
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
  const perf = await checkCanvas(app, snap, stress);
  if (id === "proj-atlas-growth") await checkTimelineNotification(page);
  if (stress) {
    assert.equal(perf.totalNodes, stress.nodes + expected.total_principles);
    assert.equal(perf.totalEdges, expected.total_edges);
    if (process.env.KS_PERF_HARD_BUDGET === "1" && id === "proj-stress-3k-dense") {
      assert.ok(
        perf.total.p95 <= 16.6,
        `dense 3K interaction P95 ${perf.total.p95.toFixed(1)}ms exceeds 16.6ms`,
      );
    }
    // Exercise the document beyond the first 40 entries, including search and file scope.
    const doc = "cases/stress-case-" + String(expected.total_cases).padStart(3, "0") + ".md";
    const beforeSearch = performance.now();
    await page.locator("#scope-toggle-btn").hover();
    await page.locator("#scope-doc-search-input").fill(path.basename(doc, ".md"));
    const row = page.locator('#scope-droplist-docs-scroll [data-scope-doc-path="' + doc + '"]');
    const lastCount = snap.scene.nodes.filter(n => n.case_id === path.basename(doc, ".md")).length;
    assert.ok(lastCount > 0);
    assert.equal(await row.locator(".ks-scope-doc-count").innerText(), lastCount + " 个节点");
    await row.click();
    await page.mouse.move(850, 450);
    await page.locator('#scope-toggle-btn[data-canvas-scope="file"]').waitFor();
    await page.locator(docTitle(doc)).waitFor({ state: "attached" });
    const focusMs = Math.round(performance.now() - beforeSearch);
    await app.capture(id + "-focus");
    await page.locator("#scope-toggle-btn").click();
    await page.locator('#scope-toggle-btn[data-canvas-scope="project"]').waitFor();
    await page.locator("#stage-toggle-agent").click();
    assert.deepEqual(app.errors, []);
    console.log(id, { openMs, focusMs, frames: perf.sampleCount, p95: perf.total.p95 });
    return { id, name, mode, doc, expected, stress, openMs, focusMs, perf };
  }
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
  return { id, name, mode, doc, source, sample, expected, pending, openMs, perf };
}

export async function checkRestart({ page, host, errors, calls }, entries) {
  const ids = entries.map(e => e.id);
  assert.deepEqual(host.snap.projects.map(p => p.project_id).sort(), [...ids].sort());
  assert.equal(host.snap.active_project_id, ids.at(-1));
  const last = entries.at(-1);
  assert.equal(host.snap.scene.nodes.length, last.stress.nodes + last.expected.total_principles);
  assert.equal(host.snap.scene.edges.length, last.expected.total_edges);
  await expand(page, '[data-folder-tier="cases"]', ".tree-folder-left");
  await page.locator('.tree-item[data-rel-path="' + last.doc + '"]').waitFor({ state: "attached" });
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
