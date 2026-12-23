import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { syncDesign } from "./sync-design.mjs";

const root = join(import.meta.dirname, "..");
const design = readFileSync(join(root, "DESIGN.md"), "utf8");

test("checked-in design tokens match desktop CSS", () => {
  syncDesign({ check: true });
});

test("Google DESIGN.md CLI reports no errors or warnings", () => {
  // The CLI also exits successfully on warnings, including a missing YAML block.
  const cli = fileURLToPath(import.meta.resolve("@google/design.md"));
  const report = JSON.parse(execFileSync(process.execPath, [cli, "lint", "DESIGN.md"], {
    cwd: root, encoding: "utf8",
  }));
  assert.equal(report.summary.errors + report.summary.warnings, 0, JSON.stringify(report.findings, null, 2));
});

test("sync follows shared and component CSS, ignores overrides and preserves all prose", t => {
  const directory = mkdtempSync(join(tmpdir(), "keystave-design-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "DESIGN.md");
  const styles = "apps/desktop/src/styles";
  cpSync(join(root, styles), join(directory, styles), { recursive: true });
  const original = design + "\n---\n\nKeep this Markdown and its trailing spaces.  \n";
  writeFileSync(file, original);
  const tokens = join(directory, styles, "tokens.css");
  const sidebar = join(directory, styles, "sidebar.css");
  writeFileSync(tokens, readFileSync(tokens, "utf8") + `
    :root { --primary: #e2eee9; --dur-tab-slider: 275ms; --fs-sm: 13.25px; }
    @media (prefers-reduced-motion: reduce) { :root { --dur-tab-slider: 0ms; } }
  `);
  writeFileSync(sidebar, readFileSync(sidebar, "utf8") + "\n.ks-ribbon { gap: 7.5px; }\n");

  assert.throws(() => syncDesign({ directory, check: true }), /pnpm design:sync/);
  assert.equal(readFileSync(file, "utf8"), original);
  assert.equal(syncDesign({ directory }), true);
  const updated = readFileSync(file, "utf8");
  const yaml = parse(updated.slice(4, updated.indexOf("\n---\n")));
  assert.equal(yaml.colors.primary, "#e2eee9");
  assert.equal(yaml.typography.body.fontSize, "13.25px");
  assert.equal(yaml.motion["tab-slider"].duration, "275ms");
  assert.equal(yaml.spacing["ribbon-gap"], "7.5px");
  assert.equal(updated.slice(updated.indexOf("\n---\n")), original.slice(original.indexOf("\n---\n")));
  assert.equal(syncDesign({ directory }), false);
  assert.equal(syncDesign({ directory, check: true }), false);

  for (const damaged of [original.replace("\n---\n", "\n"), "---\nname: Unmanaged\n---\n\n# Preserve this file\n"]) {
    writeFileSync(file, damaged);
    assert.throws(() => syncDesign({ directory }), /boundaries/);
    assert.equal(readFileSync(file, "utf8"), damaged);
  }
  writeFileSync(file, updated);
  writeFileSync(tokens, ":root {}");
  assert.throws(() => syncDesign({ directory }), /Missing design declaration/);
  assert.equal(readFileSync(file, "utf8"), updated);
});
