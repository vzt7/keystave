// Launch the embedded desktop with the last successfully retained workspace.
// Require an existing project so a typo can never initialize a different vault.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

const { values, positionals } = parseArgs({
  args: process.argv.slice(2).filter(arg => arg !== "--"), allowPositionals: true,
  options: { run: { type: "string" }, once: { type: "boolean" }, scale: { type: "boolean" } },
});
const base = path.resolve(import.meta.dirname, "../../demo-projects");
const pointer = path.join(base, values.scale ? ".latest-scale-test" : ".latest-project-test");
assert.ok(values.run || fs.existsSync(pointer), "Run pnpm test:projects --keep first");
const run = values.run ?? fs.readFileSync(pointer, "utf8").trim();
assert.match(run, /^ks-(?:projects|scale)-[a-zA-Z0-9]{6}$/);
const root = path.join(base, run);
const id = positionals[0] ?? "proj-atlas-growth";
assert.ok(positionals.length <= 1 && /^[a-z0-9-]+$/.test(id), "Usage: pnpm projects:open [folder] [--run name] [--scale] [--once]");
const project = path.join(root, "projects", id);
const home = path.join(root, "ks-home");
assert.ok(fs.existsSync(path.join(project, ".keystave/project.json")) &&
  fs.existsSync(path.join(home, "projects.json")), "Missing retained project " + project);
for (const dir of [root, project, home]) {
  assert.equal(fs.realpathSync.native(dir), path.join(fs.realpathSync.native(base), path.relative(base, dir)),
    "Retained directories must be local to this test run");
}
const registry = JSON.parse(fs.readFileSync(path.join(home, "projects.json"), "utf8"));
assert.ok(registry.some(entry => fs.existsSync(entry.path) &&
  fs.realpathSync.native(entry.path) === fs.realpathSync.native(project)), "Project no longer registered in this batch");
console.log("Keystave ·", project);
const result = spawnSync("cargo", [
  "run", "--quiet", "-p", "keystave-desktop-tauri", "--bin", "keystave-desktop-tauri",
  "--", "--vault", project, "--port", "0", ...(values.once ? ["--once"] : []),
], {
  stdio: "inherit",
  env: { ...process.env, KEYSTAVE_HOME: home, KEYSTAVE_VAULT: project, KEYSTAVE_FIXTURE_WEBVIEW: "1",
    KEYSTAVE_WORKSPACE_POINTER_FILE: path.join(root, "workspace_path") },
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
