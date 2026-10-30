// Copies the HUD entry page and icons next to the esbuild bundle so `dist/` is a complete
// Tauri `frontendDist` (served on `tauri://localhost`) and dev-server root.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DIST_DIR = path.join(appDir, "dist");
export const INDEX_HTML_SOURCE = path.join(appDir, "index.html");

/** `[source relative to apps/desktop, path inside dist/]` */
export const STATIC_FILES = [
  ["index.html", "index.html"],
  ["src-tauri/icons/128x128@2x.png", "icon.png"],
  ["src-tauri/icons/128x128@2x.png", "apple-touch-icon.png"],
  ["src-tauri/icons/icon.ico", "favicon.ico"],
];

export function copyStaticAssets() {
  fs.mkdirSync(DIST_DIR, { recursive: true });
  for (const [from, to] of STATIC_FILES) {
    fs.copyFileSync(path.join(appDir, from), path.join(DIST_DIR, to));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  copyStaticAssets();
}
