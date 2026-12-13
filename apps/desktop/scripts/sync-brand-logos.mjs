// Generates `src/workbench/ui/brandLogos.generated.ts` from `@lobehub/icons-static-svg` plus a
// small set of Keystave custom brand marks (VS Code, Zed, Pi, Antigravity crisp gradient, Prompt).
//
// Usage:
//   pnpm --filter @keystave/desktop run sync:logos
//   node ./scripts/sync-brand-logos.mjs --check
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(scriptDir, "..");
const lobeIconsDir = path.join(appDir, "node_modules/@lobehub/icons-static-svg/icons");
const outputPath = path.join(appDir, "src/workbench/ui/brandLogos.generated.ts");

/**
 * Single manifest of every synced brand icon (both LLM model providers/makers and external MCP
 * clients). Keys are canonical brand IDs referenced by `BrandLogo.tsx` and `modelProviderBrand.ts`.
 *
 * - `lobe`: basename (without `.svg`) inside `@lobehub/icons-static-svg/icons/`.
 * - `color`: optional default CSS `color` on `<svg>` so `currentColor` fills stay readable on dark HUD.
 * - `replaceFills`: optional exact hex remapping for dark-theme contrast adjustments.
 */
const LOBE_MANIFEST = {
  // ── LLM Model Makers & Providers ───────────────────────────────────────────
  openai: { lobe: "openai", color: "#ECECF1" },
  anthropic: { lobe: "claude-color" },
  deepseek: { lobe: "deepseek-color" },
  openrouter: { lobe: "openrouter-color" },
  ollama: { lobe: "ollama", color: "#ECECF1" },
  lmstudio: { lobe: "lmstudio", color: "#9D8CFF" },
  gemini: { lobe: "gemini-color" },
  gemma: { lobe: "gemma-color" },
  google: { lobe: "google-color" },
  vertex: { lobe: "vertexai-color" },
  qwen: { lobe: "qwen-color", replaceFills: { "#082dff": "#5C6CFF" } },
  alibaba: { lobe: "alibabacloud-color" },
  kimi: { lobe: "kimi-color", color: "#ECECF1" },
  zhipu: { lobe: "zhipu-color" },
  minimax: { lobe: "minimax-color" },
  xai: { lobe: "grok", color: "#ECECF1" },
  mistral: { lobe: "mistral-color" },
  groq: { lobe: "groq", color: "#F55036" },
  siliconflow: { lobe: "siliconcloud-color" },
  meta: { lobe: "meta-color" },
  azure: { lobe: "azureai-color" },
  microsoft: { lobe: "microsoft-color" },
  bedrock: { lobe: "bedrock-color" },
  together: { lobe: "together-color" },
  fireworks: { lobe: "fireworks-color", replaceFills: { "#5019C5": "#8B5CF6" } },
  cerebras: { lobe: "cerebras-color", color: "#ECECF1" },
  cohere: { lobe: "cohere-color" },
  perplexity: { lobe: "perplexity-color" },
  huggingface: { lobe: "huggingface-color" },
  nvidia: { lobe: "nvidia-color" },
  doubao: { lobe: "doubao-color" },
  volcengine: { lobe: "volcengine-color" },
  stepfun: { lobe: "stepfun-color" },
  hunyuan: { lobe: "hunyuan-color" },
  spark: { lobe: "spark-color" },
  wenxin: { lobe: "wenxin-color" },
  yi: { lobe: "yi-color", color: "#ECECF1" },
  baichuan: { lobe: "baichuan-color" },
  xiaomi: { lobe: "xiaomimimo", color: "#FF6900" },
  cloudflare: { lobe: "cloudflare-color" },
  vercel: { lobe: "vercel", color: "#F2F2F7" },
  github: { lobe: "githubcopilot", color: "#ECECF1" },
  vllm: { lobe: "vllm-color" },
  deepinfra: { lobe: "deepinfra-color" },
  novita: { lobe: "novita-color" },
  sambanova: { lobe: "sambanova-color" },
  hyperbolic: { lobe: "hyperbolic-color" },
  internlm: { lobe: "internlm-color" },
  ling: { lobe: "ling-color", replaceFills: { "#144DFF": "#4C7BFF" } },
  ai21: { lobe: "ai21", color: "#E91E63" },

  // ── External MCP Clients (LobeHub-backed; shared brands reuse aliases below) ─
  claude_code: { lobe: "claudecode-color" },
  cursor: { lobe: "cursor", color: "#EDECEC" },
  codex: { lobe: "codex-color" },
  windsurf: { lobe: "windsurf", color: "#58E6D9" },
  trae: { lobe: "trae-color" },
  kiro: { lobe: "kiro-color" },
};

/**
 * Custom marks not present in `@lobehub/icons-static-svg` or intentionally refined for Keystave's
 * 12–14px dark-chrome rendering (e.g. filter-free Antigravity radial gradients, two-tone OpenCode).
 */
const CUSTOM_LOGOS = {
  vscode: {
    viewBox: "0 0 100 100",
    svgAttrs: { fill: "none" },
    children: [
      {
        tag: "mask",
        attrs: {
          id: "vscode-mask",
          width: "100",
          height: "100",
          x: "0",
          y: "0",
          maskUnits: "userSpaceOnUse",
        },
        style: { maskType: "alpha" },
        children: [
          {
            tag: "path",
            attrs: {
              fill: "#fff",
              fillRule: "evenodd",
              clipRule: "evenodd",
              d: "M70.912 99.317a6.223 6.223 0 0 0 4.96-.19l20.589-9.907A6.25 6.25 0 0 0 100 83.587V16.413a6.25 6.25 0 0 0-3.54-5.632L75.874.874a6.226 6.226 0 0 0-7.104 1.21L29.355 38.04 12.187 25.01a4.162 4.162 0 0 0-5.318.236l-5.506 5.009a4.168 4.168 0 0 0-.004 6.162L16.247 50 1.36 63.583a4.168 4.168 0 0 0 .004 6.162l5.506 5.01a4.162 4.162 0 0 0 5.318.236l17.168-13.032L68.77 97.917a6.217 6.217 0 0 0 2.143 1.4ZM75.015 27.3 45.11 50l29.906 22.701V27.3Z",
            },
          },
        ],
      },
      {
        tag: "g",
        attrs: { mask: "url(#vscode-mask)" },
        children: [
          {
            tag: "path",
            attrs: {
              fill: "#0065A9",
              d: "M96.461 10.796 75.857.876a6.23 6.23 0 0 0-7.107 1.207l-67.451 61.5a4.167 4.167 0 0 0 .004 6.162l5.51 5.009a4.167 4.167 0 0 0 5.32.236l81.228-61.62c2.725-2.067 6.639-.124 6.639 3.297v-.24a6.25 6.25 0 0 0-3.539-5.63Z",
            },
          },
          {
            tag: "path",
            attrs: {
              fill: "#007ACC",
              d: "m96.461 89.204-20.604 9.92a6.229 6.229 0 0 1-7.107-1.207l-67.451-61.5a4.167 4.167 0 0 1 .004-6.162l5.51-5.009a4.167 4.167 0 0 1 5.32-.236l81.228 61.62c2.725 2.067 6.639.124 6.639-3.297v.24a6.25 6.25 0 0 1-3.539 5.63Z",
            },
          },
          {
            tag: "path",
            attrs: {
              fill: "#1F9CF0",
              d: "M75.858 99.126a6.232 6.232 0 0 1-7.108-1.21c2.306 2.307 6.25.674 6.25-2.588V4.672c0-3.262-3.944-4.895-6.25-2.589a6.232 6.232 0 0 1 7.108-1.21l20.6 9.908A6.25 6.25 0 0 1 100 16.413v67.174a6.25 6.25 0 0 1-3.541 5.633l-20.601 9.906Z",
            },
          },
        ],
      },
    ],
  },
  antigravity: {
    viewBox: "0 0 24 24",
    svgAttrs: { fill: "none" },
    children: [
      {
        tag: "path",
        attrs: {
          d: "M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z",
          fill: "#3186FF",
        },
      },
      {
        tag: "path",
        attrs: {
          d: "M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z",
          fill: "url(#ag-green)",
        },
      },
      {
        tag: "path",
        attrs: {
          d: "M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z",
          fill: "url(#ag-yellow)",
        },
      },
      {
        tag: "path",
        attrs: {
          d: "M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z",
          fill: "url(#ag-red)",
        },
      },
      {
        tag: "defs",
        children: [
          {
            tag: "radialGradient",
            attrs: { gradientUnits: "userSpaceOnUse", id: "ag-green", cx: "2.5", cy: "14", r: "11.5" },
            children: [
              { tag: "stop", attrs: { offset: "0", stopColor: "#00B95C" } },
              { tag: "stop", attrs: { offset: "0.52", stopColor: "#00B95C", stopOpacity: "0.68" } },
              { tag: "stop", attrs: { offset: "1", stopColor: "#00B95C", stopOpacity: "0" } },
            ],
          },
          {
            tag: "radialGradient",
            attrs: { gradientUnits: "userSpaceOnUse", id: "ag-yellow", cx: "7.5", cy: "2.5", r: "9" },
            children: [
              { tag: "stop", attrs: { offset: "0", stopColor: "#FFE432" } },
              { tag: "stop", attrs: { offset: "0.52", stopColor: "#FBBC04", stopOpacity: "0.72" } },
              { tag: "stop", attrs: { offset: "1", stopColor: "#FBBC04", stopOpacity: "0" } },
            ],
          },
          {
            tag: "radialGradient",
            attrs: { gradientUnits: "userSpaceOnUse", id: "ag-red", cx: "18.5", cy: "5.5", r: "9.5" },
            children: [
              { tag: "stop", attrs: { offset: "0", stopColor: "#FC413D" } },
              { tag: "stop", attrs: { offset: "0.52", stopColor: "#FC413D", stopOpacity: "0.65" } },
              { tag: "stop", attrs: { offset: "1", stopColor: "#FC413D", stopOpacity: "0" } },
            ],
          },
        ],
      },
    ],
  },
  zed: {
    viewBox: "0 0 24 24",
    svgAttrs: { fill: "none" },
    children: [
      {
        tag: "path",
        attrs: {
          fill: "#3B82F6",
          d: "M2.25 1.5a.75.75 0 0 0-.75.75v16.5H0V2.25A2.25 2.25 0 0 1 2.25 0h20.095c1.002 0 1.504 1.212.795 1.92L10.764 14.298h3.486V12.75h1.5v1.922a1.125 1.125 0 0 1-1.125 1.125H9.264l-2.578 2.578h11.689V9h1.5v9.375a1.5 1.5 0 0 1-1.5 1.5H5.185L2.562 22.5H21.75a.75.75 0 0 0 .75-.75V5.25H24v16.5A2.25 2.25 0 0 1 21.75 24H1.655C.653 24 .151 22.788.86 22.08L13.19 9.75H9.75v1.5h-1.5V9.375A1.125 1.125 0 0 1 9.375 8.25h5.314l2.625-2.625H5.625V15h-1.5V5.625a1.5 1.5 0 0 1 1.5-1.5h13.19L21.438 1.5z",
        },
      },
    ],
  },
  opencode: {
    viewBox: "0 0 24 24",
    svgAttrs: { fill: "none" },
    children: [
      { tag: "path", attrs: { fill: "#5A5858", d: "M16 10v8H8v-8h8Z" } },
      {
        tag: "path",
        attrs: {
          fill: "#F1ECEC",
          fillRule: "evenodd",
          clipRule: "evenodd",
          d: "M20 22H4V2h16v20Zm-4-16H8v12h8V6Z",
        },
      },
    ],
  },
  pi: {
    viewBox: "140 140 520 520",
    svgAttrs: { fill: "none" },
    children: [
      { tag: "path", attrs: { fill: "#F09082", d: "M165.29 165.29H517.36V400H400V282.65H165.29Z" } },
      {
        tag: "path",
        attrs: {
          fill: "#4D9ABF",
          d: "M165.29 282.65H282.65V400H400V517.36H282.65V634.72H165.29Z",
        },
      },
      { tag: "path", attrs: { fill: "#F1BE58", d: "M517.36 400H634.72V634.72H517.36Z" } },
    ],
  },
  prompt: {
    viewBox: "0 0 24 24",
    svgAttrs: { fill: "none" },
    children: [
      {
        tag: "defs",
        children: [
          {
            tag: "linearGradient",
            attrs: {
              id: "prompt-ink",
              x1: "3.5",
              y1: "6.5",
              x2: "9.75",
              y2: "20",
              gradientUnits: "userSpaceOnUse",
            },
            children: [
              { tag: "stop", attrs: { offset: "0", stopColor: "#FAF9F5" } },
              { tag: "stop", attrs: { offset: "1", stopColor: "#DDDAD0" } },
            ],
          },
          {
            tag: "linearGradient",
            attrs: {
              id: "prompt-spark",
              x1: "12.75",
              y1: "4.25",
              x2: "20.75",
              y2: "12.25",
              gradientUnits: "userSpaceOnUse",
            },
            children: [
              { tag: "stop", attrs: { offset: "0", stopColor: "#FDE68A" } },
              { tag: "stop", attrs: { offset: "0.52", stopColor: "#F59E0B" } },
              { tag: "stop", attrs: { offset: "1", stopColor: "#D97706" } },
            ],
          },
        ],
      },
      {
        tag: "path",
        attrs: {
          d: "M3.5 7 9.75 13.25 3.5 19.5",
          stroke: "url(#prompt-ink)",
          strokeWidth: "2.5",
          strokeLinecap: "round",
          strokeLinejoin: "round",
        },
      },
      {
        tag: "path",
        attrs: {
          d: "M11.75 19.5h8.5",
          stroke: "#B7B3A9",
          strokeWidth: "2.5",
          strokeLinecap: "round",
        },
      },
      {
        tag: "path",
        attrs: {
          fill: "url(#prompt-spark)",
          d: "M16.75 3.25C16.75 6.9 18.1 8.25 21.75 8.25 18.1 8.25 16.75 9.6 16.75 13.25 16.75 9.6 15.4 8.25 11.75 8.25 15.4 8.25 16.75 6.9 16.75 3.25Z",
        },
      },
    ],
  },
};

const SVG_ATTR_MAP = {
  "clip-path": "clipPath",
  "clip-rule": "clipRule",
  "color-interpolation-filters": "colorInterpolationFilters",
  "fill-opacity": "fillOpacity",
  "fill-rule": "fillRule",
  "flood-color": "floodColor",
  "flood-opacity": "floodOpacity",
  "stop-color": "stopColor",
  "stop-opacity": "stopOpacity",
  "stroke-dasharray": "strokeDasharray",
  "stroke-dashoffset": "strokeDashoffset",
  "stroke-linecap": "strokeLinecap",
  "stroke-linejoin": "strokeLinejoin",
  "stroke-miterlimit": "strokeMiterlimit",
  "stroke-opacity": "strokeOpacity",
  "stroke-width": "strokeWidth",
  "xlink:href": "xlinkHref",
};

const DROPPED_ROOT_ATTRS = new Set(["xmlns", "xmlns:xlink", "width", "height", "style", "viewBox"]);

function camelCssProp(name) {
  return name.trim().replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

function parseStyleString(raw) {
  const out = {};
  for (const part of raw.split(";")) {
    const idx = part.indexOf(":");
    if (idx < 0) continue;
    const key = camelCssProp(part.slice(0, idx));
    const val = part.slice(idx + 1).trim();
    if (key && val) out[key] = val;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseAttributes(rawAttrString, isRoot, replaceFills) {
  const attrs = {};
  let style;
  let viewBox = "0 0 24 24";
  const attrRe = /([a-zA-Z_:][\w:.-]*)\s*=\s*"([^"]*)"/g;
  for (const m of rawAttrString.matchAll(attrRe)) {
    const rawName = m[1];
    let value = m[2];
    if (rawName === "viewBox") {
      viewBox = value;
      continue;
    }
    if (isRoot && DROPPED_ROOT_ATTRS.has(rawName)) {
      continue;
    }
    if (rawName === "style") {
      style = parseStyleString(value);
      continue;
    }
    const mapped = SVG_ATTR_MAP[rawName] ?? rawName;
    if (replaceFills && (mapped === "fill" || mapped === "stopColor" || mapped === "stroke")) {
      const lowered = value.toLowerCase();
      for (const [from, to] of Object.entries(replaceFills)) {
        if (lowered === from.toLowerCase()) {
          value = to;
          break;
        }
      }
    }
    attrs[mapped] = value;
  }
  return { viewBox, attrs, style };
}

function parseSvgToSpec(svgText, options = {}) {
  const cleaned = svgText
    .replace(/<\?xml[\s\S]*?\?>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<title[\s\S]*?<\/title>/gi, "")
    .trim();

  const tagRe = /<(\/?)([a-zA-Z][\w:-]*)((?:\s+[^<>]*?)?)(\/?)>/g;
  const stack = [];
  let root = null;

  for (const match of cleaned.matchAll(tagRe)) {
    const isClose = match[1] === "/";
    const tag = match[2];
    const rawAttrs = match[3] ?? "";
    const isSelfClosing = match[4] === "/";

    if (isClose) {
      const top = stack.pop();
      if (!top || top.tag !== tag) {
        throw new Error(`Mismatched closing tag </${tag}> (expected </${top?.tag ?? "none"}>)`);
      }
      continue;
    }

    const isRoot = tag === "svg" && !root;
    const { viewBox, attrs, style } = parseAttributes(rawAttrs, isRoot, options.replaceFills);

    if (isRoot) {
      const svgAttrs = Object.keys(attrs).length > 0 ? attrs : { fill: "none" };
      if (!svgAttrs.fill) svgAttrs.fill = "none";
      root = {
        tag: "svg",
        viewBox,
        svgAttrs,
        ...(options.color ? { color: options.color } : {}),
        children: [],
      };
      if (!isSelfClosing) stack.push(root);
      continue;
    }

    const node = { tag };
    if (Object.keys(attrs).length > 0) node.attrs = attrs;
    if (style) node.style = style;

    const parent = stack[stack.length - 1];
    if (!parent) {
      throw new Error(`Unexpected element <${tag}> outside <svg>`);
    }
    if (!parent.children) parent.children = [];
    parent.children.push(node);

    if (!isSelfClosing) {
      stack.push(node);
    }
  }

  if (stack.length !== 0 || !root) {
    throw new Error(`Unbalanced SVG document (remaining stack: ${stack.map((n) => n.tag).join(",")})`);
  }

  const spec = {
    viewBox: root.viewBox,
    svgAttrs: root.svgAttrs,
    ...(root.color ? { color: root.color } : {}),
    children: root.children,
  };
  return spec;
}

function buildGeneratedSource() {
  const pkgPath = path.join(appDir, "node_modules/@lobehub/icons-static-svg/package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  const entries = {};

  for (const [id, entry] of Object.entries(LOBE_MANIFEST)) {
    const svgPath = path.join(lobeIconsDir, `${entry.lobe}.svg`);
    if (!fs.existsSync(svgPath)) {
      throw new Error(`Missing @lobehub/icons-static-svg icon for "${id}": ${svgPath}`);
    }
    const rawSvg = fs.readFileSync(svgPath, "utf8");
    entries[id] = parseSvgToSpec(rawSvg, {
      color: entry.color,
      replaceFills: entry.replaceFills,
    });
  }

  for (const [id, spec] of Object.entries(CUSTOM_LOGOS)) {
    entries[id] = spec;
  }

  const lines = [
    `// AUTO-GENERATED by scripts/sync-brand-logos.mjs from @lobehub/icons-static-svg@${pkg.version} + custom Keystave marks.`,
    "// Do not hand-edit; run `pnpm --filter @keystave/desktop run sync:logos` to update.",
    "",
    "export interface BrandLogoSvgNode {",
    "  readonly tag: string;",
    "  readonly attrs?: Readonly<Record<string, string>>;",
    "  readonly style?: Readonly<Record<string, string>>;",
    "  readonly children?: readonly BrandLogoSvgNode[];",
    "}",
    "",
    "export interface BrandLogoSpec {",
    "  readonly viewBox: string;",
    "  readonly svgAttrs?: Readonly<Record<string, string>>;",
    "  readonly color?: string;",
    "  readonly children: readonly BrandLogoSvgNode[];",
    "}",
    "",
    "export const BRAND_LOGO_SPECS = " + JSON.stringify(entries, null, 2) + " as const satisfies Record<string, BrandLogoSpec>;",
    "",
    "export type BrandLogoId = keyof typeof BRAND_LOGO_SPECS;",
    "",
  ];
  return lines.join("\n");
}

const checkOnly = process.argv.includes("--check");
const nextSource = buildGeneratedSource();

if (checkOnly) {
  const current = fs.existsSync(outputPath) ? fs.readFileSync(outputPath, "utf8") : "";
  if (current !== nextSource) {
    console.error("brandLogos.generated.ts is out of date. Run: pnpm --filter @keystave/desktop run sync:logos");
    process.exit(1);
  }
  console.log("brandLogos.generated.ts is up to date.");
} else {
  fs.writeFileSync(outputPath, nextSource, "utf8");
  const count = Object.keys(LOBE_MANIFEST).length + Object.keys(CUSTOM_LOGOS).length;
  console.log(`Synced ${count} brand logos (${Object.keys(LOBE_MANIFEST).length} LobeHub + ${Object.keys(CUSTOM_LOGOS).length} custom) -> ${path.relative(appDir, outputPath)}`);
}
