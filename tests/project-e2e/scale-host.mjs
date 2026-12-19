import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { REPO_ROOT } from "../agentic-e2e/harness.ts";
import { scales } from "./scale.mjs";

const keep = process.argv.includes("--keep");
const root = fs.realpathSync(fs.mkdtempSync(path.join(
  keep ? path.join(REPO_ROOT, "demo-projects") : os.tmpdir(), "ks-scale-",
)));
const projects = path.join(root, "projects");
const home = path.join(root, "ks-home");
fs.mkdirSync(home, { recursive: true });
const rows = [];
try {
  for (const [preset, nodes, edges, cases] of scales) {
    const json = JSON.parse(execFileSync("python3", [
      "scripts/gen-stress-project.py", "--preset", preset, "--vault", projects,
      "--seed", "42", "--unfolded", "--json",
    ], { cwd: REPO_ROOT, encoding: "utf8", env: { ...process.env, KEYSTAVE_HOME: home } }));
    assert.deepEqual([json.nodes, json.edges, json.cases], [nodes, edges, cases]);
    const started = performance.now();
    const result = spawnSync("target/debug/keystave-desktop-tauri", [
      "--vault", path.join(projects, json.id), "--once", "--port", "0",
    ], {
      cwd: REPO_ROOT, encoding: "utf8",
      env: { ...process.env, KEYSTAVE_HOME: home, KEYSTAVE_SECRET_STORE: "ephemeral" },
    });
    assert.equal(result.status, 0, result.stderr);
    const summary = JSON.parse(result.stdout.match(/\{.*\}/s)?.[0] ?? "{}");
    assert.equal(summary.node_count, nodes + 3);
    assert.equal(summary.edge_count, edges);
    rows.push({ id: json.id, nodes, edges, cases, openMs: Math.round(performance.now() - started) });
    console.log("PASS", json.id, rows.at(-1));
  }
  fs.writeFileSync(path.join(root, "results.json"), JSON.stringify(rows, null, 2) + "\n");
  if (keep) {
    fs.writeFileSync(path.join(root, "latest"), path.basename(root) + "\n");
    fs.renameSync(path.join(root, "latest"), path.join(REPO_ROOT, "demo-projects", ".latest-scale-test"));
    console.log("Retained", projects);
  }
} finally {
  if (!keep) fs.rmSync(root, { recursive: true, force: true });
}
