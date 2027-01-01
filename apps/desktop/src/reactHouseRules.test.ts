// Static guards for the React islands (docs/standards/frontend-and-canvas.md §3.1, and §4 rules 5 and 8, cited below as §4.5 and §4.8).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.dirname(SRC_DIR);

function listFiles(dir: string, ext: string): string[] {
  return (readdirSync(dir, { recursive: true }) as string[])
    .filter((rel) => rel.endsWith(ext))
    .map((rel) => path.join(dir, rel));
}

const relToApp = (abs: string) => path.relative(APP_DIR, abs).split(path.sep).join("/");

test("toast placement never queries the entire document on editor changes", () => {
  const css = readFileSync(path.join(SRC_DIR, "styles/overview-and-hud.css"), "utf8");
  assert.doesNotMatch(css, /(?:\bbody|:root|\bhtml):has\([^{}]*toast-viewport/);
  assert.match(css, /#ks-react-portal\[data-canvas-stage\]\s+\[data-slot="toast-viewport"\]\s*\{[^}]*bottom:\s*90px/);
  assert.match(css, /#ks-react-portal\[data-canvas-stage\]\[data-bottom-dock-open\]\s+\[data-slot="toast-viewport"\][^{]*\{[^}]*var\(--canvas-dock-lift\)/);
});

test("dynamic UI copy uses no middle-dot separators (AGENTS.md §1.26)", () => {
  const offenders: string[] = [];
  for (const file of [...listFiles(SRC_DIR, ".ts"), ...listFiles(SRC_DIR, ".tsx")]) {
    if (/\.test\.tsx?$/.test(file)) continue;
    // Match separators in labels, template strings, JSX text and join() calls.
    // Older titles and toast codes still need to be recognized by parsers.
    const source = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*/g, "");
    if (/\s·\s|\.join\(\s*["'`]·|>·<|&middot;|&#183;/.test(source)) offenders.push(relToApp(file));
  }
  assert.deepEqual(offenders, []);
});

test("labels have no decorative status dots (AGENTS.md §1.18)", () => {
  // Icon-only notification badges and graphic controls have no accompanying label.
  const standalone = new Set([
    "ribbon-entity-filter-dot", "ribbon-mutations-unread-dot", "ribbon-update-dot",
    "tl-more-active-dot", "ks-avatar-tile-auto-dot",
  ]);
  const offenders: string[] = [];
  const sources = [path.join(APP_DIR, "index.html"), ...listFiles(SRC_DIR, ".ts"), ...listFiles(SRC_DIR, ".tsx")];
  for (const file of sources) {
    if (/\.test\.tsx?$/.test(file)) continue;
    const text = readFileSync(file, "utf8");
    for (const [, name] of text.matchAll(/\b([\w-]+-dot)\b(?!-)/g)) {
      if (!standalone.has(name)) offenders.push(relToApp(file) + " " + name);
    }
    for (const line of text.split("\n")) {
      if (/^\s*(?:\*|\/\/)/.test(line)) continue;
      if (/\brounded-full\b/.test(line) && /\bsize-(?:1(?:\.5)?\b|\[[3-7](?:\.5)?px\])/.test(line)) {
        offenders.push(relToApp(file) + " " + line.trim());
      }
      if (/[●•∙]\s+\S|(?:class(?:Name)?|data-slot)=["']dot["']/.test(line)) {
        offenders.push(relToApp(file) + " " + line.trim());
      }
    }
  }
  for (const file of listFiles(SRC_DIR, ".css")) {
    const css = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!/::(?:before|after)/.test(selector) || /(?:-radio|type="radio")/.test(selector)) continue;
      if (/border-radius:\s*(?:50%|100%|99+px)/.test(body) &&
          /(?:width|inline-size|height|block-size):\s*[2-9](?:\.\d+)?px/.test(body)) {
        offenders.push(relToApp(file) + " " + selector.trim());
      }
    }
  }
  assert.deepEqual(offenders, []);
});

test("generated shadcn/ui components follow the house rules (§4.8)", () => {
  const rules: Array<[string, RegExp]> = [
    ["left-edge border", /(?:^|[\s"'`])(?:[\w-]+:)*border-(?:l|s)(?:-[^\s"'`]*)?(?=[\s"'`])/m],
    ["gradient", /\bbg-(?:linear|radial|conic|gradient)-|(?:linear|radial|conic)-gradient\(/],
    ["emoji", /\p{Extended_Pictographic}/u],
    ["native dialog", /\bwindow\.(?:alert|confirm|prompt)\b/],
    ["lucide-react import", /from\s+["']lucide-react["']/],
  ];
  const files = listFiles(path.join(SRC_DIR, "components"), ".tsx");
  assert.ok(files.length > 0, "src/components/ui/ holds the generated components");
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    for (const [name, pattern] of rules) {
      assert.ok(!pattern.test(source), `${relToApp(file)}: ${name} breaks the house rules`);
    }
  }
  const pkg = JSON.parse(readFileSync(path.join(APP_DIR, "package.json"), "utf8"));
  assert.equal(pkg.dependencies?.["lucide-react"], undefined, "icons come from icons.ts via <Icon>");
  assert.equal(pkg.devDependencies?.["lucide-react"], undefined, "icons come from icons.ts via <Icon>");
});

test("dangerouslySetInnerHTML appears only in allowlisted components (§4.5)", () => {
  const allowlist = new Set(["src/components/icon.tsx"]);
  const offenders = listFiles(SRC_DIR, ".tsx")
    .filter((file) => !file.endsWith(".test.tsx"))
    .filter((file) => readFileSync(file, "utf8").includes("dangerouslySetInnerHTML"))
    .map(relToApp)
    .filter((rel) => !allowlist.has(rel));
  assert.deepEqual(offenders, []);
});

test(".ts modules never import .tsx, so node --test can load them (D5)", () => {
  const specifier =
    /(?:import|export)\s[^;]*?from\s+["']([^"']+)["']|import\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;
  /** Whether `target`, imported from `file`, resolves to a `.tsx` module (bundler resolution). */
  const isTsx = (file: string, target: string) => {
    if (target.endsWith(".tsx") || target.startsWith("#components/")) return true;
    if (!target.startsWith(".") || /\.[cm]?[jt]s$/.test(target)) return false;
    const base = path.resolve(path.dirname(file), target);
    return existsSync(`${base}.tsx`) || existsSync(path.join(base, "index.tsx"));
  };
  const offenders: string[] = [];
  for (const file of listFiles(SRC_DIR, ".ts")) {
    for (const match of readFileSync(file, "utf8").matchAll(specifier)) {
      const target = match[1] ?? match[2] ?? match[3] ?? "";
      if (isTsx(file, target)) offenders.push(`${relToApp(file)} -> ${target}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test("no generated utility shares a name with a class the legacy HUD uses (§3.1)", () => {
  const outFile = path.join(mkdtempSync(path.join(tmpdir(), "ks-tw-")), "out.css");
  const cliEntry = path.join(
    path.dirname(createRequire(import.meta.url).resolve("@tailwindcss/cli/package.json")),
    "dist/index.mjs",
  );
  execFileSync(process.execPath, [cliEntry, "-i", "./src/styles/index.css", "-o", outFile], {
    cwd: APP_DIR,
    stdio: "ignore",
  });
  const css = readFileSync(outFile, "utf8");
  // Nested legacy @media and @container rules have the same indentation as utilities.
  const utilities = new Set(
    parseCssRules(outFile, css)
      .filter((rule) => rule.utility)
      .flatMap((rule) => splitSelectorList(rule.selector))
      .flatMap((selector) => [...selector.matchAll(/^\.((?:\\.|[\w-])+)/g)])
      .map((m) => m[1].replace(/\\(.)/g, "$1")),
  );
  assert.ok(utilities.has("flex"), "utilities are generated from the .tsx sources");

  const legacy = new Set<string>();
  const addTokens = (value: string) => {
    for (const token of value.split(/\s+/)) if (/^[a-z][\w-]*$/i.test(token)) legacy.add(token);
  };
  for (const m of readFileSync(path.join(APP_DIR, "index.html"), "utf8").matchAll(/class="([^"]*)"/g)) {
    addTokens(m[1]);
  }
  for (const name of readdirSync(path.join(SRC_DIR, "styles"))) {
    if (!name.endsWith(".css") || name === "index.css" || name === "react-islands.css") continue;
    const sheet = readFileSync(path.join(SRC_DIR, "styles", name), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const m of sheet.matchAll(/\.([a-zA-Z][\w-]*)/g)) legacy.add(m[1]);
  }
  for (const file of listFiles(SRC_DIR, ".ts").filter((f) => !f.endsWith(".test.ts"))) {
    const source = readFileSync(file, "utf8");
    for (const m of source.matchAll(/class(?:Name)?\s*[=:]\s*\\?["'`]([^"'`]*)/g)) {
      addTokens(m[1].replace(/\$\{[^}]*\}/g, " "));
    }
    for (const m of source.matchAll(/classList\.(?:add|remove|toggle|contains|replace)\(([^)]*)\)/g)) {
      for (const q of m[1].matchAll(/["'`]([^"'`]+)["'`]/g)) addTokens(q[1]);
    }
  }
  assert.deepEqual([...utilities].filter((name) => legacy.has(name)), []);
});

interface CssRule {
  file: string;
  selector: string;
  body: string;
  layered: boolean;
  utility: boolean;
}

/** Top-level and at-rule-nested style rules of a stylesheet, with whether an `@layer` encloses them. */
function parseCssRules(file: string, css: string): CssRule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: CssRule[] = [];
  const stack: Array<{ kind: "layer" | "keyframes" | "at" | "rule"; selector: string; bodyStart: number }> = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "{") {
      const prelude = text.slice(start, i).trim();
      const kind = prelude.startsWith("@layer")
        ? "layer"
        : prelude.startsWith("@keyframes")
          ? "keyframes"
          : prelude.startsWith("@")
            ? "at"
            : "rule";
      stack.push({ kind, selector: prelude, bodyStart: i + 1 });
      start = i + 1;
    } else if (ch === "}") {
      const frame = stack.pop();
      if (frame?.kind === "rule" && !stack.some((f) => f.kind === "keyframes")) {
        rules.push({
          file,
          selector: frame.selector,
          body: text.slice(frame.bodyStart, i),
          layered: stack.some((f) => f.kind === "layer"),
          utility: stack.some((f) => f.selector === "@layer utilities"),
        });
      }
      start = i + 1;
    } else if (ch === ";") {
      start = i + 1;
    }
  }
  return rules;
}

function splitSelectorList(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of list) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      out.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  out.push(current.trim());
  return out.filter(Boolean);
}

test("legacy CSS has no unlayered rule that would override utilities inside islands (§3.1)", () => {
  const files = readdirSync(path.join(SRC_DIR, "styles"))
    .filter((name) => name.endsWith(".css") && name !== "index.css" && name !== "react-islands.css")
    .map((name) => path.join(SRC_DIR, "styles", name));
  const rules = files.flatMap((file) => parseCssRules(relToApp(file), readFileSync(file, "utf8")));

  const universalAllowlist = new Set([
    "body.ks-canvas-dragging *",
    "body.ks-drawer-resizing *",
    "body.ks-timeline-dragging *",
    '.ks-workspace[data-sidebar-resizing="true"] *',
  ]);
  const globalAllowlist = new Set(["html", "body", ":root"]);
  const problems: string[] = [];
  for (const rule of rules.filter((r) => !r.layered)) {
    for (const selector of splitSelectorList(rule.selector)) {
      const compounds = selector.split(/\s*[>+~]\s*|\s+/).filter(Boolean);
      const subject = compounds[compounds.length - 1];
      if (/^\*(?::hover)?::-webkit-scrollbar[\w-]*(?::hover)?$/.test(subject)) continue;
      if (subject === "*") {
        // Unlayered `*` beats every utility; only drag-state cursor rules may target it.
        const ok =
          universalAllowlist.has(selector) &&
          !/(?:^|[;\s])(?:margin|padding|border|box-sizing|display|width|height)\b/.test(rule.body);
        if (!ok) problems.push(`${rule.file}: ${selector}`);
        continue;
      }
      const anyScope = compounds.some((c) => /[.#[]/.test(c));
      const bareTag = subject.replace(/(?<=\w):{1,2}[\w-]+(?:\([^)]*\))?/g, "");
      // Custom elements (`pi-user-message`) are never rendered by islands.
      const allowed = globalAllowlist.has(bareTag) || bareTag.includes("-");
      if (!anyScope && !allowed) problems.push(`${rule.file}: ${selector}`);
    }
  }
  assert.deepEqual(problems, []);

  const resetLayered = rules.some(
    (r) => r.file.endsWith("tokens.css") && r.selector === "*" && r.layered && /padding:\s*0/.test(r.body),
  );
  assert.ok(resetLayered, "tokens.css keeps the universal reset inside @layer base");
});

test("only ipcSnapshots publishes workbench snapshots, revision acknowledgements and HUD snapshots", () => {
  const snapshotWrite = /\bwb\.(?:SNAP|lastSyncedRevisions)(?:!?\.\w+)*\s*(?:\?\?|\|\||&&)?=(?!=)/;
  const hudWrite = /\bhudStore\.(?:getState\(\)\.setSnapshot\b|setState\s*\(\s*\{[^}]*\bsnapshot\b)/;
  const offenders: string[] = [];
  for (const file of [...listFiles(SRC_DIR, ".ts"), ...listFiles(SRC_DIR, ".tsx")]) {
    const rel = relToApp(file);
    if (rel === "src/workbench/core/ipcSnapshots.ts" || /\.test\.tsx?$/.test(rel)) continue;
    const source = readFileSync(file, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*/g, "");
    if (snapshotWrite.test(source) || hudWrite.test(source)) offenders.push(rel);
  }
  assert.deepEqual(offenders, [], "route snapshot changes through workbench/core/ipcSnapshots.ts");
});

test("TypeScript module graph stays acyclic across src/ (AGENTS.md §1.4)", () => {
  const sourceFiles = [...listFiles(SRC_DIR, ".ts"), ...listFiles(SRC_DIR, ".tsx")].sort();
  const resolveRelativeImport = (fromFile: string, spec: string): string | null => {
    if (!spec.startsWith(".")) return null;
    const base = path.resolve(path.dirname(fromFile), spec);
    for (const cand of [
      base,
      `${base}.ts`,
      `${base}.tsx`,
      path.join(base, "index.ts"),
      path.join(base, "index.tsx"),
    ]) {
      if ((cand.endsWith(".ts") || cand.endsWith(".tsx")) && existsSync(cand)) {
        return cand;
      }
    }
    return null;
  };

  const specifierRe =
    /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g;
  const graph = new Map<string, string[]>();
  const selfImports: string[] = [];

  for (const file of sourceFiles) {
    const stripped = readFileSync(file, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*/g, "");
    const deps = new Set<string>();
    for (const match of stripped.matchAll(specifierRe)) {
      const target = resolveRelativeImport(file, match[1] ?? "");
      if (!target) continue;
      if (target === file) {
        selfImports.push(relToApp(file));
      } else {
        deps.add(target);
      }
    }
    graph.set(file, [...deps].sort());
  }

  assert.deepEqual(selfImports, [], "no module imports itself");

  let nextIndex = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];

  const strongconnect = (node: string): void => {
    const idx = nextIndex++;
    indices.set(node, idx);
    lowlink.set(node, idx);
    stack.push(node);
    onStack.add(node);

    for (const dep of graph.get(node) ?? []) {
      if (!indices.has(dep)) {
        strongconnect(dep);
        lowlink.set(node, Math.min(lowlink.get(node)!, lowlink.get(dep)!));
      } else if (onStack.has(dep)) {
        lowlink.set(node, Math.min(lowlink.get(node)!, indices.get(dep)!));
      }
    }

    if (lowlink.get(node) === indices.get(node)) {
      const component: string[] = [];
      while (true) {
        const w = stack.pop()!;
        onStack.delete(w);
        component.push(w);
        if (w === node) break;
      }
      if (component.length > 1) {
        cycles.push(component.map(relToApp).sort());
      }
    }
  };

  for (const node of graph.keys()) {
    if (!indices.has(node)) strongconnect(node);
  }

  assert.deepEqual(cycles, [], "module import graph must remain acyclic (including import type)");
});

test("every role=tablist and floating role=menu/listbox wires unified tab-slider or menu-hover-pill (DESIGN.md)", () => {
  const sources: string[] = [
    path.join(APP_DIR, "index.html"),
    ...listFiles(SRC_DIR, ".tsx").filter((f) => !f.endsWith(".test.tsx")),
    ...listFiles(path.join(SRC_DIR, "plugins"), ".ts").filter((f) => !f.endsWith(".test.ts")),
  ];

  const missingTabSliders: string[] = [];
  const missingHoverPills: string[] = [];

  for (const file of sources) {
    const text = readFileSync(file, "utf8");
    const rel = relToApp(file);
    for (const m of text.matchAll(/role=["'](tablist|menu|listbox)["']/g)) {
      const kind = m[1];
      const idx = m.index ?? 0;
      const line = text.slice(0, idx).split("\n").length;
      const openWindow = text.slice(Math.max(0, idx - 220), Math.min(text.length, idx + 1200));
      if (kind === "tablist") {
        const ok =
          openWindow.includes('data-slot="tab-slider"') ||
          /data-tab-indicator=["'](?:none|semantic-tint)["']/.test(openWindow);
        if (!ok) {
          missingTabSliders.push(`${rel}:${line}`);
        }
      } else {
        const ok =
          openWindow.includes('data-has-hover-pill="true"') ||
          openWindow.includes('data-hover-pill="exempt"') ||
          openWindow.includes("ks-toolbar-droplist");
        if (!ok) {
          missingHoverPills.push(`${rel}:${line} (role="${kind}")`);
        }
      }
    }
  }

  assert.deepEqual(missingTabSliders, [], "every role=tablist must render [data-slot='tab-slider']");
  assert.deepEqual(
    missingHoverPills,
    [],
    "every floating role=menu/listbox must wire data-has-hover-pill='true' (or exempt card grids)",
  );

  // Verify base UI Tabs primitive and imperative autocomplete popovers also wire the shared engines.
  const tabsTsx = readFileSync(path.join(SRC_DIR, "components", "ui", "tabs.tsx"), "utf8");
  assert.ok(
    tabsTsx.includes("useSlidingTabIndicator") && tabsTsx.includes('data-slot="tab-slider"'),
    "Base UI TabsList must render a unified sliding indicator",
  );
  const cmSetupTs = readFileSync(path.join(SRC_DIR, "workbench", "editor", "codeMirrorSetup.ts"), "utf8");
  assert.ok(
    cmSetupTs.includes("attachSlidingMenuHoverPill") && cmSetupTs.includes('"data-has-hover-pill"'),
    "CodeMirror autocomplete must wire the unified sliding menu hover pill",
  );
  const composerChromeTsx = readFileSync(
    path.join(SRC_DIR, "workbench", "ui", "AgentComposerChromeIsland.tsx"),
    "utf8",
  );
  assert.ok(
    composerChromeTsx.includes("attachSlidingMenuHoverPill") &&
      composerChromeTsx.includes('data-slot="menu-hover-pill"'),
    "Agent composer popover must wire the unified sliding menu hover pill",
  );
});

test("ivory and dark buttons share hover colors across legacy HUD and Base UI", () => {
  const styles = path.join(SRC_DIR, "styles");
  const rules = listFiles(styles, ".css").flatMap(file => parseCssRules(file, readFileSync(file, "utf8")));
  const checkHover = (selectors: string[], token: string) => {
    for (const selector of selectors) {
      const hover = rules.find(rule => splitSelectorList(rule.selector).includes(selector));
      assert.ok(hover?.body.includes(`var(${token})`), `${selector} must use ${token}`);
    }
  };
  checkHover([
    ".ks-modal-submit-btn:hover", ".source-extract-confirm-btn.is-primary:hover",
    ".ap-card-btn.primary:hover", ".ap-send-btn:hover",
    ".ks-board-empty-btn.primary:hover", ".ks-board-sel-btn.primary:hover",
  ], "--primary-hover");
  checkHover([
    ".ks-btn:hover", ".ks-btn.cmdk-trigger:hover", ".ks-onb-copy-btn:hover",
    "#ks-settings-modal .ks-settings-ghost-btn:hover:not(:disabled)",
  ], "--surface-control-hover");

  const theme = readFileSync(path.join(styles, "react-islands.css"), "utf8");
  const button = readFileSync(path.join(SRC_DIR, "components/ui/button.tsx"), "utf8");
  for (const [utility, token] of [["primary-hover", "--primary-hover"], ["control-hover", "--surface-control-hover"]]) {
    assert.ok(theme.includes(`--color-${utility}: var(${token})`));
    assert.ok(button.includes(`hover:bg-${utility}`));
  }
});

test("motion tokens, global reduced-motion, and PIT-07 list row shadows stay unified (DESIGN.md)", () => {
  const tokensCss = readFileSync(path.join(SRC_DIR, "styles", "tokens.css"), "utf8");
  for (const token of [
    "--ease-spatial:",
    "--dur-interactive:",
    "--dur-hover-pill:",
    "--dur-tab-slider:",
    "--surface-hover-pill:",
    "--border-hover-pill:",
    "--surface-hover-pill-danger:",
    "--border-hover-pill-danger:",
    "--surface-active-wash:",
    "--border-active-wash:",
  ]) {
    assert.ok(tokensCss.includes(token), `tokens.css must define ${token}`);
  }
  assert.match(
    tokensCss,
    /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*\[data-slot="tab-slider"\][\s\S]*\[data-slot="menu-hover-pill"\][\s\S]*transition:\s*none\s*!important;/,
    "tokens.css must globally disable tab-slider and menu-hover-pill transitions under prefers-reduced-motion",
  );

  // Guard persistent list rows with active inset box-shadow against PIT-07 shadow pop-in.
  const styleFiles = ["sidebar.css", "settings.css", "modals-and-plugins.css"];
  const rules = styleFiles.flatMap((name) =>
    parseCssRules(name, readFileSync(path.join(SRC_DIR, "styles", name), "utf8")),
  );
  const guardedListRows = [
    ".tree-item",
    ".chronicle-node-item",
    ".entity-chip",
    ".mutation-card",
    ".ks-avatar-tile",
    ".ks-theme-card",
    ".ks-mode-lib-card",
  ];
  for (const sel of guardedListRows) {
    const baseRule = rules.find((r) => splitSelectorList(r.selector).includes(sel));
    assert.ok(baseRule, `expected base CSS rule for ${sel}`);
    assert.match(
      baseRule.body,
      /box-shadow:\s*inset\s+0\s+1px\s+0\s+rgba\(\s*255,\s*255,\s*255,\s*0\s*\)/,
      `${sel} must declare transparent resting inset shadow for smooth PIT-07 active transition`,
    );
    assert.match(
      baseRule.body,
      /transition:[^;]*box-shadow/,
      `${sel} must transition box-shadow alongside background/border/color`,
    );
  }
});
