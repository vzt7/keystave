import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "../agentic-e2e/harness.ts";
import { expand, openFolder, openSource, submit } from "./scenarios.mjs";

export const scales = [
  ["stress-1k", 1000, 2000, 15],
  ["stress-3k", 3000, 6000, 40],
  ["stress-3k-dense", 3000, 24000, 40],
  ["stress-10k", 10000, 20000, 120],
  ["stress-30k", 30000, 60000, 360],
];

export const browserScales = [scales[0], scales[2]];

export function* generateGraphs(python, projects, large) {
  for (const [preset, nodes, edges, cases] of large ? browserScales : scales.slice(0, 1)) {
    const stats = JSON.parse(execFileSync(python, [
      "scripts/gen-stress-project.py", "--preset", preset, "--vault", projects, "--seed", "42",
      "--no-register", "--unfolded", "--json",
    ], { cwd: REPO_ROOT, encoding: "utf8" }));
    assert.deepEqual([stats.id, stats.nodes, stats.edges, stats.cases], ["proj-" + preset, nodes, edges, cases]);
    yield {
      id: stats.id, mode: "decision_os", stress: { nodes, seed: stats.seed },
      expected: {
        total_cases: cases, total_edges: edges, total_principles: 3, source_files: 3,
        active_nodes: stats.active_nodes, falsified_nodes: stats.falsified_nodes,
        stale_nodes: stats.stale_nodes, unclassified_kinds: [],
      },
    };
  }
}

// A documentation-heavy workspace exercises a different path from indexing case nodes.
export async function importArchive(app, dir) {
  const { page } = app;
  const name = "社区口述史 · 十六个街区的田野笔记";
  const fileNames = ["采访纪要.md", "录音索引.txt", "地名核对.markdown", "二访提纲.md"];
  const ignored = ["草稿", ".obsidian", "node_modules", "dist", "target"];
  const files = [];
  for (let block = 1; block <= 16; block++) {
    for (let month = 1; month <= 16; month++) {
      const district = "街区 " + String(block).padStart(2, "0");
      const period = new Date(Date.UTC(2024, month - 1)).toISOString().slice(0, 7);
      const folder = [district, period.slice(0, 4), period].join("/");
      fs.mkdirSync(path.join(dir, folder), { recursive: true });
      for (const [index, file] of fileNames.entries()) {
        const rel = folder + "/" + file;
        const ref = "录音编号 " + district + " / " + period + " / " + index;
        const text = [ref, [
          "受访者回忆，旧码头搬迁后，早市的摊位跟着渡口往西挪了一条街。",
          "00:02:10 点名和录音授权。00:16:42 描述旧渡口的方位。00:27:05 核对公交站名。",
          "旧名「水门口」与地图上的「西水门」是否同一处？待对照老站牌和校刊。",
          "请受访者在空白地图上画出上学路线。回访时带上原始照片，先不要展示标注。",
        ][index]];
        if (block === 16 && month === 16 && index === 1) {
          for (let n = 1; n <= 4096; n++) text.push("转写片段 " + n + "　渡船到岸以后先卸货，乘客从东侧下船。");
          text.push("末段校验 · 手绘地图由街道档案室保管");
        }
        fs.writeFileSync(path.join(dir, rel), text.join("\n") + "\n");
        files.push(rel);
      }
    }
  }
  fs.writeFileSync(path.join(dir, ".gitignore"), "草稿/\n");
  for (const folder of ignored) {
    fs.mkdirSync(path.join(dir, folder));
    fs.writeFileSync(path.join(dir, folder, "采访纪要.md"), "排除目录中的同名笔记");
  }
  await openFolder(app, dir, "existing_notes");
  await page.locator('[data-proj-theme-tab="creative"]').click();
  await page.locator('[data-proj-mode-card="knowledge_inquiry"]').click();
  await page.locator("#new-proj-name").fill(name);
  const start = performance.now();
  const snap = await submit(app, dir);
  const openMs = Math.round(performance.now() - start);
  assert.equal(snap.overview.total_cases, 0);
  assert.equal(snap.overview.active_mode, "knowledge_inquiry");
  assert.equal(snap.overview.source_inventory.unextracted_sources, 1024);
  assert.deepEqual(snap.vault_files.filter(f => f.kind === "source").map(f => f.rel_path).sort(),
    files.map(f => "sources/" + f).sort());
  await expand(page, '[data-folder-tier="sources"]', ".tree-folder-left");
  const content = page.locator("#cm6-editor-host .cm-content");
  for (const rel of [files[0], files.at(-4), files.at(-3)]) {
    const parts = rel.split("/").slice(0, -1);
    for (let depth = 1; depth <= parts.length; depth++) {
      const folder = parts.slice(0, depth).join("/");
      await expand(page, '[data-source-subdir="' + folder + '"]', ".tree-subfolder-left");
    }
    await openSource(page, rel);
    const first = fs.readFileSync(path.join(dir, rel), "utf8").split("\n")[0];
    await content.getByText(first, { exact: true }).waitFor();
  }
  await content.focus();
  await page.keyboard.press("ControlOrMeta+End");
  await content.getByText("末段校验", { exact: false }).waitFor();
  await app.capture("archive-editor");
  assert.deepEqual(app.errors, []);
  return { id: snap.active_project_id, name, mode: snap.overview.active_mode, folder: "archive",
    openMs, source: files.at(-3), sourceCount: files.length };
}
