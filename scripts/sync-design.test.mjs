import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { syncDesign } from "./sync-design.mjs";

const root = join(import.meta.dirname, "..");
const design = readFileSync(join(root, "DESIGN.md"), "utf8");

test("checked-in design defaults match tokens.css", () => {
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

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "keystave-design-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "DESIGN.md");
  const styles = "apps/desktop/src/styles";
  mkdirSync(join(directory, styles), { recursive: true });
  const tokens = join(directory, styles, "tokens.css");
  const css = readFileSync(join(root, styles, "tokens.css"), "utf8");
  writeFileSync(tokens, css);
  const original = design + "\n---\n\nKeep this Markdown and its trailing spaces.  \n";
  writeFileSync(file, original);
  return { directory, file, tokens, css, original };
}

test("tokens.css alone reproduces the YAML, regardless of component and media overrides", t => {
  const { directory, file, tokens, css, original } = fixture(t);
  assert.equal(syncDesign({ directory, check: true }), false);
  writeFileSync(tokens, css + `
    .ks-ribbon { --space-ribbon-gap: 1px; gap: 1px; }
    @media (prefers-reduced-motion: reduce) { :root { --dur-tab-slider: 0ms; } }
  `);
  writeFileSync(join(directory, "apps/desktop/src/styles/sidebar.css"), ".ks-ribbon { gap: 99px; }");
  assert.equal(syncDesign({ directory }), false);
  assert.equal(readFileSync(file, "utf8"), original);
});

test("sync follows public defaults and aliases, preserves prose and is idempotent", t => {
  const { directory, file, tokens, css, original } = fixture(t);
  writeFileSync(tokens, css + `
    :root {
      --primary: #e2eee9;
      --fs-sm: 13.25px;
      --dur-tab-slider: 275ms;
      --dur-drawer: 0.25s;
      --space-ribbon-gap: 7.5px;
      --radius-menu: 11px;
      --radius-dialog: var(--radius-menu);
      --status-stale: #facade;
      --sidebar-width: 252px;
      --leading-assistant-reply: 1.8;
    }
  `);
  assert.throws(() => syncDesign({ directory, check: true }), /pnpm design:sync/);
  assert.equal(readFileSync(file, "utf8"), original);
  assert.equal(syncDesign({ directory }), true);
  const updated = readFileSync(file, "utf8");
  const yaml = parse(updated.slice(4, updated.indexOf("\n---\n")));
  assert.equal(yaml.colors.primary, "#e2eee9");
  assert.equal(yaml.typography.body.fontSize, "13.25px");
  assert.equal(yaml.motion["tab-slider"].duration, "275ms");
  assert.equal(yaml.motion.drawer.duration, "250ms");
  assert.equal(yaml.spacing["ribbon-gap"], "7.5px");
  assert.equal(yaml.rounded.dialog, "11px");
  assert.equal(yaml.rounded.menu, "11px");
  assert.equal(yaml.colors["status-stale"], "#facade");
  assert.equal(yaml.components["label-status-stale"].textColor, "{colors.status-stale}");
  assert.ok(Object.keys(yaml.components).every(name => !name.startsWith("dot-")));
  assert.equal(yaml.components.sidebar.width, "252px");
  assert.equal(yaml.typography["assistant-reply"].lineHeight, 1.8);
  assert.equal(updated.slice(updated.indexOf("\n---\n")), original.slice(original.indexOf("\n---\n")));
  assert.equal(syncDesign({ directory }), false);
  assert.equal(syncDesign({ directory, check: true }), false);
});

test("invalid document boundaries or token references never overwrite the file", t => {
  const { directory, file, tokens, css, original } = fixture(t);
  for (const damaged of [original.replace("\n---\n", "\n"), "---\nname: Unmanaged\n---\n\n# Preserve this file\n"]) {
    writeFileSync(file, damaged);
    assert.throws(() => syncDesign({ directory }), /boundaries/);
    assert.equal(readFileSync(file, "utf8"), damaged);
  }
  writeFileSync(file, original);
  for (const [value, error] of [
    ["var(--missing)", /Missing design declaration: --missing/],
    ["var(--radius-menu)", /Circular design declaration: --radius-menu/],
  ]) {
    writeFileSync(tokens, css + `\n:root { --radius-menu: ${value}; }`);
    assert.throws(() => syncDesign({ directory }), error);
    assert.equal(readFileSync(file, "utf8"), original);
  }
});
