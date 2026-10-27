import { Icons } from "../icons.ts";
import {
  renderShadcnBadgeHtml,
  renderShadcnButtonHtml,
  renderShadcnCardHtml,
  renderShadcnInputHtml,
  renderShadcnSwitchHtml,
} from "../shadcnPrimitives.ts";
import {
  type KeystonePluginDefinition,
  type KeystonePluginManifest,
  defineKeystonePlugin,
  escapePluginHtml,
  formatPluginAgentMarkdownToHtml,
  sanitizePluginHtmlFragment,
} from "./pluginContracts.ts";
import { resolvePresetUrlPluginDefinition } from "./presetUrlPlugins.ts";

// ============================================================================
// Third-Party URL Loader & ESM/CommonJS Sandbox Evaluator
// ============================================================================

export function exposeGlobalPluginSdk(): void {
  const g = globalThis as unknown as Record<string, unknown>;
  g.KeystonePluginSDK = {
    defineKeystonePlugin,
    Icons,
    escapePluginHtml,
    sanitizePluginHtmlFragment,
    formatPluginAgentMarkdownToHtml,
    primitives: {
      renderBadgeHtml: renderShadcnBadgeHtml,
      renderButtonHtml: renderShadcnButtonHtml,
      renderCardHtml: renderShadcnCardHtml,
      renderInputHtml: renderShadcnInputHtml,
      renderSwitchHtml: renderShadcnSwitchHtml,
    },
  };
}

/**
 * Transforms standard ESM `import` / `export` statements into CommonJS equivalents
 * so remote ESM scripts, named exports (`export const manifest`, `export function activate`),
 * default exports, and CommonJS bundles all execute seamlessly inside the isolated evaluator.
 */
export function transpileEsmPluginSource(sourceCode: string): string {
  return (
    sourceCode
      // 1. Named imports: `import { a, b as c } from "@keystone/..."`
      .replace(
        /^\s*import\s*\{([^}]+)\}\s*from\s*["'][^"']+["']\s*;?/gm,
        (_m, importsRaw: string) => {
          const mapped = importsRaw
            .split(",")
            .map((part) => part.trim())
            .filter(Boolean)
            .map((part) => {
              const asMatch = part.match(/^([a-zA-Z0-9_$]+)\s+as\s+([a-zA-Z0-9_$]+)$/);
              return asMatch ? `${asMatch[1]}: ${asMatch[2]}` : part;
            })
            .join(", ");
          return `const { ${mapped} } = KeystonePluginSDK;`;
        },
      )
      // 2. Namespace or default import: `import * as sdk from "..."` or `import sdk from "..."`
      .replace(
        /^\s*import\s+(?:\*\s+as\s+)?([a-zA-Z0-9_$]+)\s+from\s*["'][^"']+["']\s*;?/gm,
        "const $1 = KeystonePluginSDK;",
      )
      // 3. `export default ...`
      .replace(/^\s*export\s+default\s+/gm, "module.exports.default = ")
      // 4. `export const/let/var <name> = ...`
      .replace(
        /^\s*export\s+(?:const|let|var)\s+([a-zA-Z0-9_$]+)\s*=\s*/gm,
        "module.exports.$1 = ",
      )
      // 5. `export [async] function <name>(...)`
      .replace(
        /^\s*export\s+(async\s+)?function\s+([a-zA-Z0-9_$]+)\s*\(/gm,
        "module.exports.$2 = $1function $2(",
      )
  );
}

export async function evaluatePluginSourceCode(
  sourceCode: string,
  sourceUrl: string,
  manifestOverride?: KeystonePluginManifest,
): Promise<KeystonePluginDefinition> {
  let capturedPlugin: KeystonePluginDefinition | null = null;
  const sdk = {
    defineKeystonePlugin: (def: KeystonePluginDefinition) => {
      capturedPlugin = def;
      return def;
    },
    registerKeystonePlugin: (def: KeystonePluginDefinition) => {
      capturedPlugin = def;
      return def;
    },
    Icons,
    escapePluginHtml,
    sanitizePluginHtmlFragment,
    formatPluginAgentMarkdownToHtml,
    primitives: {
      renderBadgeHtml: renderShadcnBadgeHtml,
      renderButtonHtml: renderShadcnButtonHtml,
      renderCardHtml: renderShadcnCardHtml,
      renderInputHtml: renderShadcnInputHtml,
      renderSwitchHtml: renderShadcnSwitchHtml,
    },
  };

  const cjsModule: { exports: Record<string, unknown> | KeystonePluginDefinition } = {
    exports: {},
  };

  const normalizedCode = transpileEsmPluginSource(sourceCode);

  const fn = new Function(
    "KeystonePluginSDK",
    "defineKeystonePlugin",
    "Icons",
    "module",
    "exports",
    `"use strict";\nreturn (function() {\n${normalizedCode}\n})();\n//# sourceURL=${sourceUrl}`,
  );
  const returned = fn(sdk, sdk.defineKeystonePlugin, Icons, cjsModule, cjsModule.exports);
  const expObj = cjsModule.exports as Record<string, unknown>;

  let cjsResolved: KeystonePluginDefinition | null = null;
  if (typeof expObj?.activate === "function" && expObj?.manifest) {
    cjsResolved = {
      manifest: expObj.manifest as KeystonePluginManifest,
      activate: expObj.activate as KeystonePluginDefinition["activate"],
      deactivate:
        typeof expObj.deactivate === "function"
          ? (expObj.deactivate as KeystonePluginDefinition["deactivate"])
          : undefined,
    };
  } else {
    cjsResolved = (expObj?.default ?? expObj?.plugin ?? null) as KeystonePluginDefinition | null;
  }

  const resolved = (returned ?? capturedPlugin ?? cjsResolved) as KeystonePluginDefinition | null;
  if (!resolved) {
    throw new Error("Plugin script did not return or register a plugin definition");
  }
  if (manifestOverride) {
    resolved.manifest = {
      ...manifestOverride,
      ...resolved.manifest,
    };
  }
  return resolved;
}

export async function resolveOrFetchPluginFromUrl(
  trimmedUrl: string,
  lang: "zh" | "en",
  cachedSource?: string,
  forceRefetch = false,
): Promise<{ definition: KeystonePluginDefinition; sourceCodeToCache?: string }> {
  exposeGlobalPluginSdk();

  let definition: KeystonePluginDefinition | null = resolvePresetUrlPluginDefinition(trimmedUrl);
  let sourceCodeToCache: string | undefined = cachedSource;

  if (!definition) {
    try {
      const shouldAttemptFetch =
        (!sourceCodeToCache || forceRefetch) && typeof fetch === "function";
      if (shouldAttemptFetch) {
        try {
          const resp = await fetch(trimmedUrl, { cache: "no-store" });
          if (!resp.ok) {
            throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
          }
          const contentType = resp.headers.get("content-type") ?? "";
          const text = await resp.text();

          if (trimmedUrl.endsWith(".json") || contentType.includes("application/json")) {
            const manifestJson = JSON.parse(text) as KeystonePluginManifest & {
              main?: string;
              entry?: string;
            };
            const entryRel = manifestJson.main ?? manifestJson.entry;
            if (entryRel) {
              const resolvedEntryUrl = new URL(entryRel, trimmedUrl).toString();
              const entryResp = await fetch(resolvedEntryUrl, { cache: "no-store" });
              if (!entryResp.ok) {
                throw new Error(`Failed to fetch plugin entry: HTTP ${entryResp.status}`);
              }
              sourceCodeToCache = await entryResp.text();
              definition = await evaluatePluginSourceCode(
                sourceCodeToCache,
                resolvedEntryUrl,
                manifestJson,
              );
            }
          } else {
            sourceCodeToCache = text;
            definition = await evaluatePluginSourceCode(sourceCodeToCache, trimmedUrl);
          }
        } catch (networkErr) {
          if (cachedSource) {
            sourceCodeToCache = cachedSource;
            definition = await evaluatePluginSourceCode(cachedSource, trimmedUrl);
          } else {
            throw networkErr;
          }
        }
      } else if (sourceCodeToCache) {
        definition = await evaluatePluginSourceCode(sourceCodeToCache, trimmedUrl);
      }
    } catch (fetchErr) {
      try {
        const mod = await import(/* @vite-ignore */ trimmedUrl);
        definition = (mod.default ?? mod.plugin ?? null) as KeystonePluginDefinition | null;
      } catch {
        throw fetchErr;
      }
    }
  }

  if (!definition || !definition.manifest?.id || typeof definition.activate !== "function") {
    throw new Error(
      lang === "zh"
        ? "无效的插件格式：必须包含 manifest.id 与 activate(ctx) 函数"
        : "Invalid plugin format: must export manifest.id and activate(ctx)",
    );
  }

  definition.manifest.sourceUrl = trimmedUrl;
  definition.manifest.trustTier = "third-party";

  return { definition, sourceCodeToCache };
}

export async function runWithTimeout<T>(
  valueOrPromise: T | Promise<T>,
  timeoutMs: number,
  timeoutMessage: string,
): Promise<T> {
  if (
    !valueOrPromise ||
    typeof (valueOrPromise as Promise<T>).then !== "function" ||
    timeoutMs <= 0
  ) {
    return valueOrPromise;
  }
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      valueOrPromise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(timeoutMessage));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}
