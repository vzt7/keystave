// Production bundle, real Rust workbench and a private browser context. Intercept
// the asset origin in Playwright so there is no local web / WebSocket server.
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import { gunzipSync } from "node:zlib";
import { DESKTOP_DIR, HeadlessWorkbenchHost } from "../agentic-e2e/harness.ts";

const origin = "https://keystave.test";
const assets = new Set(["/index.html", "/workbench-bundle.js", "/workbench-bundle.css",
  "/canvas-compute-worker.js", "/icon.png", "/favicon.ico", "/apple-touch-icon.png"]);

export async function boot(browser, root, output, dist = path.join(DESKTOP_DIR, "dist"), options = {}) {
  const host = await HeadlessWorkbenchHost.start(null, root, options);
  try {
    return await bindWorkbench(browser, host, output, dist, root);
  } catch (error) {
    await host.close();
    throw error;
  }
}

async function bindWorkbench(browser, host, output, dist, root) {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 }, locale: "zh-CN", timezoneId: "Asia/Shanghai",
    deviceScaleFactor: 1, serviceWorkers: "block",
  });
  page.setDefaultTimeout(20_000);
  const errors = [];
  const calls = [];
  let picker;
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.fulfill({ status: 204 }); // offline fonts
    if (!assets.has(url.pathname)) {
      errors.push("Missing local asset " + url.pathname);
      return route.fulfill({ status: 404 });
    }
    return route.fulfill({ path: path.join(dist, url.pathname.slice(1)) });
  });
  async function invokeDesktop(cmd, args = {}) {
    try {
      switch (cmd) {
        case "dispatch_ipc": {
          const { command, payload, knownRevisions } = args;
          const raw = await host.dispatch(command, payload, knownRevisions);
          if (raw?.error) throw new Error(raw.error);
          calls.push(command);
          if (command === "project_mode_schema") return { snapshot_omitted: true, result: raw };
          return raw;
        }
        case "snapshot_revisions": return host.dispatch(cmd, {});
        case "pick_project_directory": {
          assert.ok(picker, "unexpected folder picker");
          const selection = picker;
          picker = null;
          return selection;
        }
        case "set_app_zoom": return args.factor;
        case "list_open_targets":
        case "agent_session_list":
        case "agent_session_load": return [];
        case "byok_effort_catalog": {
          const { updated_at, effort } = JSON.parse(gunzipSync(fs.readFileSync(
            path.join(DESKTOP_DIR, "model-catalog", "models.json.gz"))).toString());
          return { updated_at, stale: false, effort: updated_at > args.known ? effort : null };
        }
        case "probe_agent_environment":
        case "app_update_check": return null;
        case "embedding_model":
          calls.push("embedding_model:" + args.action);
          return await host.dispatch(cmd, args);
        case "plugin_state_load": {
          const file = path.join(root, "ks-home", "plugins.json");
          if (!fs.existsSync(file)) return null;
          return { global: JSON.parse(fs.readFileSync(file, "utf8")), project: null,
            project_id: host.snap.active_project_id, project_root: host.snap.active_project_root };
        }
        case "plugin_state_save": {
          assert.equal(args.scope, "global");
          fs.mkdirSync(path.join(root, "ks-home"), { recursive: true });
          fs.writeFileSync(path.join(root, "ks-home", "plugins.json"), JSON.stringify(args.data));
          return null;
        }
        default: throw new Error("Unhandled native command " + cmd);
      }
    } catch (error) {
      errors.push((args.command || cmd) + ": " + error.message);
      throw error;
    }
  }
  // A 30k scene has millions of fields. Transport a JSON reply, avoiding a separate
  // Playwright protocol wrapper for each field of every node and edge.
  await page.exposeFunction("invokeDesktop", async (...args) => JSON.stringify(await invokeDesktop(...args)));
  await page.addInitScript(() => {
    window.__TAURI__ = { core: { invoke: async (...args) => JSON.parse(await window.invokeDesktop(...args)) } };
  });
  return {
    host, page, errors, calls,
    pick: (dir) => { picker = dir; },
    async capture(name) {
      await page.mouse.move(8, 8);
      // Wait for drawer resize, tab fade and menu dismissal, ignoring infinite glows.
      await page.waitForFunction(() => document.getAnimations().every(animation =>
        animation.playState !== "running" || animation.effect?.getComputedTiming().iterations === Infinity));
      await page.screenshot({ path: path.join(output, name + ".png"), animations: "disabled" });
    },
    load: () => page.goto(origin + "/index.html"),
    async close() {
      await page.close().finally(() => host.close());
    },
  };
}
