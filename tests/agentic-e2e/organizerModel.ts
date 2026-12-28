// Offline organizer tests use the exact release inputs in an isolated host
// home, or serve them on loopback to exercise the real downloader and cache.
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import path from "node:path";
import { pipeline } from "node:stream/promises";

const source = path.resolve(import.meta.dirname, "../../assets/organizer");
export const modelId = fs.readFileSync(
  path.resolve(import.meta.dirname, "../../crates/keystave-core/src/embedding/MODEL"), "utf8",
).trim();
export const packageName = `keystave-${modelId}.zip`;
export function modelPackage(): string {
  const root = path.resolve(import.meta.dirname, "../..");
  const archive = path.join(root, "target/model-package", packageName);
  if (!fs.existsSync(archive)) {
    execFileSync(process.platform === "win32" ? "python" : "python3",
      ["scripts/build-model-package.py"], { cwd: root });
  }
  return archive;
}
export const modelFiles = ["e5-small.ort", "normalizer.bin", "unigram.bin"];
export const modelDirectory = (root: string) =>
  path.join(root, "ks-home", "models", modelId);

export function seedOrganizerModel(root: string) {
  const cache = modelDirectory(root);
  fs.mkdirSync(cache, { recursive: true });
  for (const file of modelFiles) {
    fs.copyFileSync(path.join(source, file), path.join(cache, file), fs.constants.COPYFILE_FICLONE);
  }
}

type Mode = "offline" | "hold" | "ready";
export async function startModelMirror(mode: Mode = "ready") {
  const input = modelPackage();
  const requests: string[] = [];
  const waiting = new Set<() => void>();
  function setMode(next: Mode) {
    mode = next;
    if (mode !== "hold") {
      for (const release of waiting) release();
      waiting.clear();
    }
  }
  const server = createServer(async (req, res) => {
    const file = req.url!.slice(1);
    requests.push(file);
    if (file !== packageName || req.method !== "GET" || req.headers.authorization || req.headers.cookie) {
      res.writeHead(400).end();
      return;
    }
    if (mode === "hold") await new Promise<void>(resolve => waiting.add(resolve));
    if (mode === "offline") {
      res.writeHead(503).end();
      return;
    }
    res.writeHead(200, { "Content-Length": fs.statSync(input).size });
    // Changing models or closing the host can cancel an in-flight transfer.
    await pipeline(fs.createReadStream(input), res).catch(() => res.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return {
    origin: `http://127.0.0.1:${address.port}/`, requests, setMode,
    close: () => new Promise<void>(resolve => {
      setMode("offline");
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}
