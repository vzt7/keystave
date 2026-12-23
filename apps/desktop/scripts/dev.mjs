import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import net from "node:net";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { syncDesign } from "../../../scripts/sync-design.mjs";
import { copyStaticAssets, DIST_DIR, INDEX_HTML_SOURCE } from "./copy-static.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DESKTOP_DIR = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(DESKTOP_DIR, "../..");
const BUNDLE_OUTFILE = path.join(DESKTOP_DIR, "dist/workbench-bundle.js");
const CSS_BUNDLE_OUTFILE = path.join(DESKTOP_DIR, "dist/workbench-bundle.css");
const ROOT_CARGO_TOML = path.join(REPO_ROOT, "Cargo.toml");
// esbuild has no Tailwind v4 integration, so the CSS bundle comes from the Tailwind CLI. It runs as a
// plain Node script (no `.bin` shim, no shell), which behaves the same on every platform.
const TAILWIND_CLI_ENTRY = path.join(
  path.dirname(createRequire(import.meta.url).resolve("@tailwindcss/cli/package.json")),
  "dist/index.mjs",
);
const TAILWIND_ARGS = [
  TAILWIND_CLI_ENTRY,
  "-i",
  "./src/styles/index.css",
  "-o",
  "./dist/workbench-bundle.css",
];

const IGNORED_PATH_SEGMENTS = new Set([
  "target",
  ".git",
  ".keystave",
  "node_modules",
  "dist",
  "tests",
  "demo-vault",
]);

const WATCHED_RUST_EXTENSIONS = new Set([".rs", ".toml", ".wgsl", ".sql"]);
const WATCHED_RUST_BASENAMES = new Set([
  "Cargo.toml",
  "Cargo.lock",
  "tauri.conf.json",
  "build.rs",
]);

/**
 * Pure filter deciding whether a changed path inside the workspace should
 * trigger an incremental Rust rebuild & hot-restart.
 */
export function shouldTriggerRustRebuild(relPath) {
  if (!relPath || typeof relPath !== "string") return false;
  const normalized = relPath
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/^\/+/, "");
  if (!normalized) return false;

  const segments = normalized.split("/").filter(Boolean);
  if (segments.length === 0) return false;

  for (let i = 0; i < segments.length - 1; i++) {
    if (IGNORED_PATH_SEGMENTS.has(segments[i])) {
      return false;
    }
  }

  const base = segments[segments.length - 1];
  if (
    IGNORED_PATH_SEGMENTS.has(base) ||
    base.startsWith(".") ||
    base.startsWith("#") ||
    base.endsWith("~") ||
    base.endsWith(".swp") ||
    base.endsWith(".swo") ||
    base.endsWith(".tmp") ||
    /^\d+$/.test(base)
  ) {
    return false;
  }

  if (WATCHED_RUST_BASENAMES.has(base)) return true;
  const ext = path.posix.extname(base).toLowerCase();
  return WATCHED_RUST_EXTENSIONS.has(ext);
}

/**
 * Parses CLI flags passed to `pnpm dev` / `node ./scripts/dev.mjs` and constructs
 * the normalized argument list forwarded to `keystave-desktop-tauri`.
 */
export function parseDevCliArgs(
  rawArgs,
  {
    defaultVault = path.join(REPO_ROOT, "demo-vault"),
    defaultPort = 4319,
    baseCwd = process.env.INIT_CWD || process.cwd(),
  } = {},
) {
  let watch = true;
  let rustWatch = true;
  let runOnce = false;
  let runMcp = false;
  let hasVault = false;
  let hasPort = false;
  let port = defaultPort;
  const forwardArgs = [];

  for (let i = 0; i < rawArgs.length; i++) {
    const arg = rawArgs[i];
    if (arg === "--") continue;

    if (arg === "--no-watch" || arg === "--no-hmr") {
      watch = false;
      continue;
    }
    if (arg === "--no-rust-watch") {
      rustWatch = false;
      continue;
    }
    if (arg === "--once") {
      runOnce = true;
      watch = false;
      forwardArgs.push(arg);
      continue;
    }
    if (arg === "--mcp") {
      runMcp = true;
      watch = false;
      forwardArgs.push(arg);
      continue;
    }
    if (arg === "--vault" && i + 1 < rawArgs.length) {
      hasVault = true;
      const resolvedVault = path.resolve(baseCwd, rawArgs[i + 1]);
      forwardArgs.push("--vault", resolvedVault);
      i += 1;
      continue;
    }
    if (arg === "--port" && i + 1 < rawArgs.length) {
      hasPort = true;
      const parsedPort = Number.parseInt(rawArgs[i + 1], 10);
      if (Number.isFinite(parsedPort) && parsedPort > 0) {
        port = parsedPort;
      }
      forwardArgs.push("--port", String(port));
      i += 1;
      continue;
    }

    forwardArgs.push(arg);
  }

  if (!hasVault) {
    forwardArgs.unshift("--vault", defaultVault);
  }
  if (!hasPort && !runMcp && !runOnce) {
    forwardArgs.push("--port", String(port));
  }

  return {
    watch,
    rustWatch,
    runOnce,
    runMcp,
    port,
    forwardArgs,
  };
}

function computeFileHashOrSentinel(absPath) {
  try {
    const stat = fs.statSync(absPath);
    if (!stat.isFile()) return null;
    const buf = fs.readFileSync(absPath);
    return crypto.createHash("sha1").update(buf).digest("hex");
  } catch (err) {
    if (err && typeof err === "object" && err.code === "ENOENT") {
      return "__deleted__";
    }
    return null;
  }
}

function seedWatchedRustHashes(hashMap, baseDir, relPrefix = "") {
  let entries;
  try {
    entries = fs.readdirSync(baseDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (IGNORED_PATH_SEGMENTS.has(entry.name) || entry.name.startsWith(".")) {
      continue;
    }
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    const abs = path.join(baseDir, entry.name);
    if (entry.isDirectory()) {
      seedWatchedRustHashes(hashMap, abs, rel);
    } else if (entry.isFile() && shouldTriggerRustRebuild(rel)) {
      const h = computeFileHashOrSentinel(abs);
      if (h) hashMap.set(abs, h);
    }
  }
}

/**
 * The `cfg(dev)` host (no `custom-protocol` feature) builds into its own target dir so switching
 * between `pnpm dev` and embedded-frontend runs never invalidates the other build's Tauri crates.
 */
export function resolveCargoTargetDir({ devHost = false } = {}) {
  const baseDir = process.env.CARGO_TARGET_DIR
    ? path.resolve(REPO_ROOT, process.env.CARGO_TARGET_DIR)
    : path.join(REPO_ROOT, "target");
  return devHost ? path.join(baseDir, "dev-host") : baseDir;
}

const MACOS_DEV_BUNDLE_IDENTIFIER = "app.keystave.desktop";

const MACOS_DEV_INFO_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDisplayName</key>
  <string>Keystave</string>
  <key>CFBundleExecutable</key>
  <string>Keystave</string>
  <key>CFBundleIconFile</key>
  <string>icon.icns</string>
  <key>CFBundleIconName</key>
  <string>Keystave</string>
  <key>CFBundleIdentifier</key>
  <string>${MACOS_DEV_BUNDLE_IDENTIFIER}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>Keystave</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>0.1.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
`;

let cachedMacosIdentitiesOutput = null;

/**
 * Parses `security find-identity -v -p codesigning` output into valid `(hash, name)` pairs,
 * skipping invalid/expired entries tagged with `(CSSMERR_...)`.
 */
export function parseMacosCodeSigningIdentities(stdout) {
  if (typeof stdout !== "string" || !stdout) {
    return [];
  }
  const identities = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (line.includes("(CSSMERR_")) continue;
    const match = /^\s*\d+\)\s+([0-9A-Fa-f]{40})\s+"([^"]+)"/.exec(line);
    if (match) {
      identities.push({ hash: match[1], name: match[2] });
    }
  }
  return identities;
}

/**
 * Picks a stable macOS dev signing identity: respects `KEYSTAVE_MACOS_DEV_SIGN_IDENTITY`
 * (`none`/`off`/`false`/`0` disables signing), or selects the first installed match in
 * `Keystave Dev` > `Apple Development:` > `Developer ID Application:` order by SHA-1 hash.
 */
export function selectMacosDevSignIdentity(
  identities,
  envValue = process.env.KEYSTAVE_MACOS_DEV_SIGN_IDENTITY,
) {
  if (typeof envValue === "string" && envValue.trim().length > 0) {
    const trimmed = envValue.trim();
    if (/^(none|off|false|0)$/i.test(trimmed)) {
      return null;
    }
    return trimmed;
  }
  const list = Array.isArray(identities) ? identities : [];
  const keystaveDev = list.find((id) => id.name.trim().toLowerCase() === "keystave dev");
  if (keystaveDev) return keystaveDev.hash;
  const appleDev = list.find((id) => id.name.startsWith("Apple Development:"));
  if (appleDev) return appleDev.hash;
  const devId = list.find((id) => id.name.startsWith("Developer ID Application:"));
  if (devId) return devId.hash;
  return null;
}

/**
 * Resolves the macOS code-signing identity for `Keystave.app` dev runs, caching the local
 * `security find-identity` lookup once per supervisor process.
 */
export function resolveMacosDevSignIdentity({
  envValue = process.env.KEYSTAVE_MACOS_DEV_SIGN_IDENTITY,
  listIdentities,
} = {}) {
  if (typeof envValue === "string" && envValue.trim().length > 0) {
    return selectMacosDevSignIdentity([], envValue);
  }
  let stdout = "";
  if (typeof listIdentities === "function") {
    stdout = listIdentities() ?? "";
  } else if (process.platform === "darwin") {
    if (cachedMacosIdentitiesOutput === null) {
      try {
        cachedMacosIdentitiesOutput = execFileSync(
          "security",
          ["find-identity", "-v", "-p", "codesigning"],
          {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
            timeout: 3000,
          },
        );
      } catch {
        cachedMacosIdentitiesOutput = "";
      }
    }
    stdout = cachedMacosIdentitiesOutput;
  }
  return selectMacosDevSignIdentity(parseMacosCodeSigningIdentities(stdout), "");
}

function copyFileCowOrFallback(src, dst) {
  try {
    fs.copyFileSync(src, dst, fs.constants.COPYFILE_FICLONE);
  } catch {
    fs.copyFileSync(src, dst);
  }
}

function defaultSignMacosAppBundle(appBundleDir, signIdentity) {
  execFileSync(
    "codesign",
    [
      "--force",
      "--sign",
      signIdentity,
      "--identifier",
      MACOS_DEV_BUNDLE_IDENTIFIER,
      "--timestamp=none",
      appBundleDir,
    ],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 15000,
    },
  );
}

function readMacosBundleStamp(stampPath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(stampPath, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Materializes `<targetDir>/debug/Keystave.app` around `keystave-desktop-tauri` on macOS so
 * LaunchServices, the Dock, the top-left Menu Bar, and Cmd+Tab display `Keystave` instead of
 * the raw Cargo binary name. Copies `Contents/MacOS/Keystave` on demand (never hard-linking, so
 * bundle signatures never mutate Cargo's raw binary) and signs with a stable local identity when
 * available so macOS Keychain ACLs and TCC grants survive incremental Rust rebuilds.
 */
export function prepareMacosDevAppBundle(
  targetDir,
  {
    iconsDir = path.join(DESKTOP_DIR, "src-tauri/icons"),
    sign = false,
    signIdentity,
    listIdentities,
    runCodesign = defaultSignMacosAppBundle,
  } = {},
) {
  const debugDir = path.join(targetDir, "debug");
  const rawBinPath = path.join(debugDir, "keystave-desktop-tauri");
  const appBundleDir = path.join(debugDir, "Keystave.app");
  const contentsDir = path.join(appBundleDir, "Contents");
  const macosDir = path.join(contentsDir, "MacOS");
  const resourcesDir = path.join(contentsDir, "Resources");
  const bundleBinPath = path.join(macosDir, "Keystave");
  const plistPath = path.join(contentsDir, "Info.plist");
  // Stored outside `Keystave.app` so it never alters sealed bundle resources.
  const stampPath = path.join(debugDir, ".Keystave.app.stamp.json");

  fs.mkdirSync(macosDir, { recursive: true });
  fs.mkdirSync(resourcesDir, { recursive: true });

  let bundleChanged = false;

  if (!fs.existsSync(plistPath) || fs.readFileSync(plistPath, "utf8") !== MACOS_DEV_INFO_PLIST) {
    fs.writeFileSync(plistPath, MACOS_DEV_INFO_PLIST, "utf8");
    bundleChanged = true;
  }

  for (const assetName of ["icon.icns", "Assets.car"]) {
    const srcAsset = path.join(iconsDir, assetName);
    const dstAsset = path.join(resourcesDir, assetName);
    if (!fs.existsSync(srcAsset)) continue;
    const srcSize = fs.statSync(srcAsset).size;
    const dstSize = fs.existsSync(dstAsset) ? fs.statSync(dstAsset).size : -1;
    if (srcSize !== dstSize) {
      fs.copyFileSync(srcAsset, dstAsset);
      bundleChanged = true;
    }
  }

  const prevStamp = readMacosBundleStamp(stampPath);

  if (fs.existsSync(rawBinPath)) {
    const rawStat = fs.statSync(rawBinPath, { bigint: true });
    const rawBinStamp = `${rawStat.ino}:${rawStat.size}:${rawStat.mtimeNs}:${rawStat.ctimeNs}`;
    let bundleStat = null;
    try {
      bundleStat = fs.statSync(bundleBinPath, { bigint: true });
    } catch {}

    // Migrate pre-existing hard-linked dev trees before copying so Cargo's binary stays untouched.
    const isHardLinkedToRaw = Boolean(bundleStat && bundleStat.ino === rawStat.ino);
    const needsBinaryCopy =
      !bundleStat || isHardLinkedToRaw || prevStamp?.rawBin !== rawBinStamp;

    let finalRawStat = rawStat;
    if (needsBinaryCopy) {
      try {
        fs.unlinkSync(bundleBinPath);
      } catch {}
      copyFileCowOrFallback(rawBinPath, bundleBinPath);
      fs.chmodSync(bundleBinPath, 0o755);
      bundleChanged = true;
      // Unlinking a pre-existing hard link updates `rawBin`'s link count and `ctimeNs`.
      if (isHardLinkedToRaw) {
        finalRawStat = fs.statSync(rawBinPath, { bigint: true });
      }
    }
    const finalRawBinStamp = `${finalRawStat.ino}:${finalRawStat.size}:${finalRawStat.mtimeNs}:${finalRawStat.ctimeNs}`;

    const shouldSign = sign || signIdentity !== undefined;
    const resolvedIdentity = shouldSign
      ? signIdentity !== undefined
        ? signIdentity === null
          ? null
          : selectMacosDevSignIdentity([], String(signIdentity))
        : resolveMacosDevSignIdentity({ listIdentities })
      : null;

    const codeSigDir = path.join(contentsDir, "_CodeSignature");
    const codeResourcesPath = path.join(codeSigDir, "CodeResources");
    let appliedSignIdentity =
      typeof prevStamp?.signIdentity === "string" ? prevStamp.signIdentity : null;

    if (resolvedIdentity) {
      const needsSign =
        bundleChanged ||
        prevStamp?.signIdentity !== resolvedIdentity ||
        !fs.existsSync(codeResourcesPath);
      if (needsSign) {
        try {
          runCodesign(appBundleDir, resolvedIdentity);
          appliedSignIdentity = resolvedIdentity;
        } catch (err) {
          fs.rmSync(codeSigDir, { recursive: true, force: true });
          const msg = err instanceof Error ? err.message : String(err);
          console.warn(
            `[keystave] warning: failed to sign dev Keystave.app (${msg}); continuing unsigned`,
          );
          appliedSignIdentity = null;
        }
      }
    } else if (bundleChanged) {
      fs.rmSync(codeSigDir, { recursive: true, force: true });
      appliedSignIdentity = null;
    }

    fs.writeFileSync(
      stampPath,
      `${JSON.stringify({ rawBin: finalRawBinStamp, signIdentity: appliedSignIdentity })}\n`,
      "utf8",
    );
  }

  return bundleBinPath;
}

function resolveDesktopBinaryPath(targetDir) {
  if (process.platform === "darwin") {
    return prepareMacosDevAppBundle(targetDir, { sign: true });
  }
  const binName =
    process.platform === "win32"
      ? "keystave-desktop-tauri.exe"
      : "keystave-desktop-tauri";
  return path.join(targetDir, "debug", binName);
}

function waitForTcpReady(port, timeoutMs = 2500) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const attempt = () => {
      const socket = net.createConnection({ host: "127.0.0.1", port });
      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        if (ok || Date.now() >= deadline) {
          resolve(ok);
        } else {
          setTimeout(attempt, 35);
        }
      };
      socket.once("connect", () => finish(true));
      socket.once("error", () => finish(false));
      socket.setTimeout(150, () => finish(false));
    };
    attempt();
  });
}

const DEV_CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

const HMR_CLIENT_SNIPPET =
  '<script data-ks-dev-hmr="true">(()=>{let s=null;const es=new EventSource("/__ks_hmr");' +
  "es.onmessage=(e)=>{if(!e.data)return;if(s!==null&&s!==e.data){location.reload();return;}s=e.data;};})();</script>";

// Keep documentation edits out of production builds and never block hot reload
// on an incomplete stylesheet or a merge conflict in DESIGN.md.
function refreshDesignTokens() {
  try {
    if (syncDesign()) console.log("[design] Updated DESIGN.md from desktop CSS.");
  } catch (error) {
    console.warn("[design] Could not sync DESIGN.md:", error.message);
  }
}

/** Builds `dist/workbench-bundle.css` once; the CLI's banner is shown only when it fails. */
function buildCssOnce() {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, TAILWIND_ARGS, {
      cwd: DESKTOP_DIR,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    proc.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    proc.on("error", reject);
    proc.on("exit", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`tailwindcss exited with code ${code}\n${stderr}`));
      }
    });
  });
}

/** Injects the SSE reload client right before `</body>` of the HUD entry page. */
export function injectHmrClient(html) {
  const idx = html.lastIndexOf("</body>");
  return idx === -1
    ? `${html}${HMR_CLIENT_SNIPPET}`
    : `${html.slice(0, idx)}${HMR_CLIENT_SNIPPET}${html.slice(idx)}`;
}

/**
 * Dev server the Tauri window loads via `--dev-url` (a `cfg(dev)` build): it serves `dist/`
 * with the live `index.html` (plus the reload client) and the `/__ks_hmr` SSE channel.
 */
function startDevServer(getStateToken) {
  const clients = new Set();
  const sockets = new Set();

  const server = http.createServer((req, res) => {
    const urlPath = decodeURIComponent((req.url ?? "/").split("?")[0]);
    if (urlPath === "/__ks_hmr") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      });
      res.write(`retry: 800\ndata: ${getStateToken()}\n\n`);
      clients.add(res);
      req.on("close", () => {
        clients.delete(res);
      });
      return;
    }
    if (urlPath === "/" || urlPath === "/index.html") {
      const html = injectHmrClient(fs.readFileSync(INDEX_HTML_SOURCE, "utf8"));
      res.writeHead(200, { "Content-Type": DEV_CONTENT_TYPES[".html"], "Cache-Control": "no-store" });
      res.end(html);
      return;
    }
    const filePath = path.resolve(DIST_DIR, `.${urlPath}`);
    const contentType = DEV_CONTENT_TYPES[path.extname(filePath)];
    if (!filePath.startsWith(DIST_DIR + path.sep) || !contentType || !fs.existsSync(filePath)) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": contentType, "Cache-Control": "no-store" });
    fs.createReadStream(filePath).pipe(res);
  });

  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  const heartbeat = setInterval(() => {
    for (const client of clients) {
      client.write(": keepalive\n\n");
    }
  }, 15000);
  heartbeat.unref();

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        port,
        broadcast() {
          const payload = `data: ${getStateToken()}\n\n`;
          for (const client of clients) {
            client.write(payload);
          }
        },
        close() {
          clearInterval(heartbeat);
          for (const client of clients) {
            try {
              client.end();
            } catch {}
          }
          clients.clear();
          for (const socket of sockets) {
            try {
              socket.destroy();
            } catch {}
          }
          sockets.clear();
          server.close();
        },
      });
    });
  });
}

async function runDevSupervisor() {
  const parsed = parseDevCliArgs(process.argv.slice(2));

  if (parsed.runMcp) {
    const mcpProc = spawn(
      "cargo",
      [
        "run",
        "-q",
        "--manifest-path",
        ROOT_CARGO_TOML,
        "--bin",
        "keystave-desktop-tauri",
        "--",
        ...parsed.forwardArgs,
      ],
      { cwd: REPO_ROOT, stdio: "inherit" },
    );
    mcpProc.on("exit", (code) => process.exit(code ?? 0));
    return;
  }

  let rustBootId = 1;
  let frontendBuildSeq = 1;
  let isInitialFrontendBuild = true;
  let frontendBuildStartMs = 0;
  let frontendBuildInFlight = null;
  let resolveFrontendBuild = null;
  let lastBundleHash = null;

  let devServer = null;
  let esbuildCtx = null;
  let cssWatchProc = null;
  const fsWatchers = [];

  let desktopProc = null;
  let activeCargoProc = null;
  let isRestartingDesktop = false;
  let isShuttingDown = false;

  const getStateToken = () => `state:${rustBootId}:${frontendBuildSeq}`;

  /** Reloads the window when the JS or CSS bundle on disk differs from the last one served. */
  const broadcastIfBundleChanged = (startMs) => {
    const nextHash = `${computeFileHashOrSentinel(BUNDLE_OUTFILE) ?? ""}:${computeFileHashOrSentinel(CSS_BUNDLE_OUTFILE) ?? ""}`;
    if (nextHash && nextHash !== lastBundleHash) {
      lastBundleHash = nextHash;
      frontendBuildSeq += 1;
      devServer?.broadcast();
      const elapsed = Math.round(performance.now() - startMs);
      console.log(`[hmr] frontend reloaded (${elapsed}ms)`);
    }
  };

  const hmrPlugin = {
    name: "keystave-dev-hmr",
    setup(build) {
      build.onStart(() => {
        frontendBuildStartMs = performance.now();
        frontendBuildInFlight = new Promise((resolve) => {
          resolveFrontendBuild = resolve;
        });
      });
      build.onEnd((result) => {
        if (resolveFrontendBuild) {
          resolveFrontendBuild();
          resolveFrontendBuild = null;
        }
        frontendBuildInFlight = null;

        if (isInitialFrontendBuild) {
          isInitialFrontendBuild = false;
          lastBundleHash = `${computeFileHashOrSentinel(BUNDLE_OUTFILE) ?? ""}:${computeFileHashOrSentinel(CSS_BUNDLE_OUTFILE) ?? ""}`;
          return;
        }
        if (result.errors.length > 0) {
          return;
        }
        broadcastIfBundleChanged(frontendBuildStartMs);
      });
    },
  };

  esbuildCtx = await esbuild.context({
    absWorkingDir: DESKTOP_DIR,
    entryPoints: [
      { in: "./src/main.tsx", out: "workbench-bundle" },
      {
        in: "./src/workbench/canvas/worker/canvasComputeWorkerEntry.ts",
        out: "canvas-compute-worker",
      },
    ],
    bundle: true,
    format: "iife",
    target: "es2022",
    logLevel: "warning",
    define: { "process.env.NODE_ENV": '"development"' },
    alias: {
      "@earendil-works/pi-ai": "./src/piAiBrowserShim.ts",
    },
    outdir: "./dist",
    plugins: [hmrPlugin],
  });

  copyStaticAssets();
  await buildCssOnce();
  if (parsed.watch) refreshDesignTokens();
  await esbuildCtx.rebuild();

  // Watch mode loads the frontend from the dev server, which needs a `cfg(dev)` host build
  // (`custom-protocol` off); one-shot runs keep the embedded `frontendDist`.
  const devHostBuild = parsed.watch && !parsed.runOnce;
  const runCargoBuild = () =>
    new Promise((resolve) => {
      const child = spawn(
        "cargo",
        [
          "build",
          "-q",
          "--manifest-path",
          ROOT_CARGO_TOML,
          "-p",
          "keystave-desktop-tauri",
          "--bin",
          "keystave-desktop-tauri",
          "--target-dir",
          resolveCargoTargetDir({ devHost: devHostBuild }),
          ...(devHostBuild ? ["--no-default-features"] : []),
        ],
        {
          cwd: REPO_ROOT,
          stdio: "inherit",
          env: {
            ...process.env,
            CARGO_TERM_COLOR: process.stdout.isTTY ? "always" : "auto",
          },
        },
      );
      activeCargoProc = child;
      child.on("exit", (code, signal) => {
        if (activeCargoProc === child) {
          activeCargoProc = null;
        }
        resolve({ code, signal });
      });
    });

  const initialBuild = await runCargoBuild();
  if (initialBuild.code !== 0) {
    await esbuildCtx.dispose();
    process.exit(initialBuild.code ?? 1);
  }

  const resolvedTargetDir = resolveCargoTargetDir({ devHost: devHostBuild });
  let binPath = resolveDesktopBinaryPath(resolvedTargetDir);

  if (!parsed.watch || parsed.runOnce) {
    await esbuildCtx.dispose();
    const oneShot = spawn(binPath, parsed.forwardArgs, {
      cwd: REPO_ROOT,
      stdio: "inherit",
    });
    oneShot.on("exit", (code) => process.exit(code ?? 0));
    return;
  }

  devServer = await startDevServer(getStateToken);
  await esbuildCtx.watch();
  // `--watch` exits when its stdin closes, so the open pipe also ends it if this supervisor dies.
  cssWatchProc = spawn(process.execPath, [...TAILWIND_ARGS, "--watch"], {
    cwd: DESKTOP_DIR,
    stdio: ["pipe", "ignore", "inherit"],
  });
  cssWatchProc.on("error", (err) => {
    console.error("[hmr] tailwindcss --watch failed to start:", err.message);
  });
  cssWatchProc.on("exit", (code, signal) => {
    if (!isShuttingDown) {
      console.error(
        `[hmr] tailwindcss --watch exited (${signal || `code ${code}`}) — CSS no longer rebuilds; restart pnpm dev`,
      );
    }
  });
  let cssReloadTimer = null;
  const cssWatcher = fs.watch(path.dirname(CSS_BUNDLE_OUTFILE), (_event, file) => {
    if (file !== path.basename(CSS_BUNDLE_OUTFILE)) return;
    const startMs = performance.now();
    clearTimeout(cssReloadTimer);
    cssReloadTimer = setTimeout(async () => {
      // A `.tsx` edit rebuilds both bundles. Wait for esbuild, whose `onEnd` reloads once with both;
      // this check then finds nothing new and only CSS-only edits reload from here.
      if (frontendBuildInFlight) await frontendBuildInFlight;
      broadcastIfBundleChanged(startMs);
      refreshDesignTokens();
    }, 50);
  });
  fsWatchers.push(cssWatcher);
  const indexWatcher = fs.watch(INDEX_HTML_SOURCE, () => {
    copyStaticAssets();
    frontendBuildSeq += 1;
    devServer?.broadcast();
    console.log("[hmr] index.html reloaded");
  });
  fsWatchers.push(indexWatcher);

  const stopDesktopProcess = () =>
    new Promise((resolve) => {
      const proc = desktopProc;
      if (!proc || proc.exitCode !== null || proc.killed) {
        desktopProc = null;
        resolve();
        return;
      }
      isRestartingDesktop = true;
      const killTimer = setTimeout(() => {
        try {
          proc.kill("SIGKILL");
        } catch {}
      }, 1500);
      killTimer.unref();

      proc.once("exit", () => {
        clearTimeout(killTimer);
        if (desktopProc === proc) {
          desktopProc = null;
        }
        resolve();
      });
      try {
        proc.kill("SIGTERM");
      } catch {
        clearTimeout(killTimer);
        desktopProc = null;
        resolve();
      }
    });

  const shutdown = async (exitCode = 0) => {
    if (isShuttingDown) return;
    isShuttingDown = true;

    for (const watcher of fsWatchers) {
      try {
        watcher.close();
      } catch {}
    }
    fsWatchers.length = 0;

    if (activeCargoProc) {
      try {
        activeCargoProc.kill("SIGTERM");
      } catch {}
      activeCargoProc = null;
    }
    if (cssWatchProc) {
      try {
        cssWatchProc.kill("SIGTERM");
      } catch {}
      cssWatchProc = null;
    }

    await stopDesktopProcess();

    if (devServer) {
      devServer.close();
      devServer = null;
    }
    if (esbuildCtx) {
      try {
        await esbuildCtx.dispose();
      } catch {}
      esbuildCtx = null;
    }
    process.exit(exitCode);
  };

  process.on("SIGINT", () => void shutdown(0));
  process.on("SIGTERM", () => void shutdown(0));

  const spawnDesktopProcess = ({ quietBanner = false } = {}) => {
    const args = [...parsed.forwardArgs, "--dev-url", `http://127.0.0.1:${devServer.port}/`];
    if (quietBanner) {
      args.push("--quiet-banner");
    }
    const child = spawn(binPath, args, {
      cwd: REPO_ROOT,
      stdio: "inherit",
    });
    desktopProc = child;
    isRestartingDesktop = false;

    child.on("exit", (code, signal) => {
      if (desktopProc === child) {
        desktopProc = null;
      }
      if (isShuttingDown || isRestartingDesktop) {
        return;
      }
      if (code === 0 && !signal) {
        void shutdown(0);
      } else {
        console.error(
          `[hmr] desktop exited (${signal || `code ${code}`}) — save a Rust file to restart`,
        );
      }
    });
  };

  spawnDesktopProcess({ quietBanner: false });

  if (parsed.rustWatch) {
    const rustFileHashes = new Map();
    seedWatchedRustHashes(rustFileHashes, path.join(REPO_ROOT, "crates"), "crates");
    seedWatchedRustHashes(
      rustFileHashes,
      path.join(REPO_ROOT, "apps/desktop/src-tauri"),
      "apps/desktop/src-tauri",
    );
    for (const rootFile of ["Cargo.toml", "Cargo.lock"]) {
      const abs = path.join(REPO_ROOT, rootFile);
      const h = computeFileHashOrSentinel(abs);
      if (h) rustFileHashes.set(abs, h);
    }

    let debounceTimer = null;
    let rustLoopRunning = false;
    let queuedChangedLabel = null;

    const processRustRebuildQueue = async () => {
      if (rustLoopRunning || isShuttingDown) return;
      rustLoopRunning = true;
      try {
        while (queuedChangedLabel && !isShuttingDown) {
          const changedLabel = queuedChangedLabel;
          queuedChangedLabel = null;

          if (frontendBuildInFlight) {
            await frontendBuildInFlight;
          }

          const t0 = performance.now();
          const { code } = await runCargoBuild();

          if (isShuttingDown) break;
          if (queuedChangedLabel) {
            // A newer Rust save arrived mid-compile; rebuild immediately with latest sources.
            continue;
          }

          if (code === 0) {
            await stopDesktopProcess();
            if (isShuttingDown) break;
            binPath = resolveDesktopBinaryPath(resolvedTargetDir);
            spawnDesktopProcess({ quietBanner: true });
            const elapsed = Math.round(performance.now() - t0);
            console.log(`[hmr] rust restarted (${elapsed}ms · ${changedLabel})`);
            await waitForTcpReady(parsed.port);
            rustBootId += 1;
            devServer?.broadcast();
          } else {
            console.error("[hmr] rust build failed — keeping current window alive");
          }
        }
      } finally {
        rustLoopRunning = false;
      }
    };

    const onRustFsEvent = (watchRootAbs, watchRelPrefix, filename) => {
      if (!filename || isShuttingDown) return;
      const relInside = String(filename).replace(/\\/g, "/");
      const repoRel = watchRelPrefix ? `${watchRelPrefix}/${relInside}` : relInside;
      if (!shouldTriggerRustRebuild(repoRel)) return;

      const absPath = path.join(watchRootAbs, relInside);
      const nextHash = computeFileHashOrSentinel(absPath);
      if (!nextHash) return;
      if (rustFileHashes.get(absPath) === nextHash) return;
      rustFileHashes.set(absPath, nextHash);

      queuedChangedLabel = path.posix.basename(repoRel);

      if (activeCargoProc) {
        try {
          activeCargoProc.kill("SIGTERM");
        } catch {}
      }

      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        void processRustRebuildQueue();
      }, 120);
    };

    const watchTargets = [
      { abs: path.join(REPO_ROOT, "crates"), rel: "crates", recursive: true },
      {
        abs: path.join(REPO_ROOT, "apps/desktop/src-tauri"),
        rel: "apps/desktop/src-tauri",
        recursive: true,
      },
      { abs: REPO_ROOT, rel: "", recursive: false },
    ];

    for (const target of watchTargets) {
      try {
        const watcher = fs.watch(
          target.abs,
          { recursive: target.recursive },
          (_event, filename) => {
            if (!filename) return;
            if (!target.recursive) {
              const name = String(filename);
              if (name !== "Cargo.toml" && name !== "Cargo.lock") return;
            }
            onRustFsEvent(target.abs, target.rel, filename);
          },
        );
        fsWatchers.push(watcher);
      } catch (err) {
        console.warn(
          `[hmr] failed to watch ${target.rel || "workspace root"}:`,
          err instanceof Error ? err.message : err,
        );
      }
    }
  }
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === __filename;

if (isDirectRun) {
  runDevSupervisor().catch((err) => {
    console.error(
      "[keystave] dev error:",
      err instanceof Error ? err.message : err,
    );
    process.exit(1);
  });
}
