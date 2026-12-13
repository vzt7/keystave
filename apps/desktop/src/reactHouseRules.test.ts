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
  const start = css.indexOf("@layer utilities {");
  assert.ok(start >= 0, "the build emits a utilities layer");
  const utilities = new Set(
    [...css.slice(start).matchAll(/^ {2}\.((?:\\.|[\w-])+)/gm)].map((m) => m[1].replace(/\\(.)/g, "$1")),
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
