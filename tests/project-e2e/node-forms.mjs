// Pixel regression probe for the actual instanced node pass. Run with node tests/project-e2e/node-forms.mjs.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { NODE_CLASS_COLORS } from "../../apps/desktop/src/workbench/canvas/drawPrimitives.ts";
import { resolveThemeModuleStyles } from "../../apps/desktop/src/workbench/canvas/theme/moduleParams.ts";
import { getCanvasTheme } from "../../apps/desktop/src/workbench/canvas/theme/themeRegistry.ts";
import { REPO_ROOT } from "../agentic-e2e/harness.ts";

const desktop = path.join(REPO_ROOT, "apps/desktop");
const { build } = createRequire(path.join(desktop, "package.json"))("esbuild");
const { outputFiles } = await build({
  stdin: {
    contents: `export { KeystaveCameraRig3D } from "./cameraRig3d.ts";
      export { sharedSdfStudioRenderer } from "./sdfStudioRenderer.ts";`,
    resolveDir: path.join(desktop, "src"),
  },
  bundle: true, write: false, globalName: "studio",
});
const output = path.join(REPO_ROOT, "target/project-e2e");
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 640 } });
  await page.addScriptTag({ content: outputFiles[0].text });
  const customMaterial = resolveThemeModuleStyles({
    ...getCanvasTheme("studio"),
    module_params: { sculpture3d: { bodyEmphasis: "#00FF80" } },
  }).material;
  const counts = await page.evaluate(({ palette, customMaterial }) => {
    const { KeystaveCameraRig3D, sharedSdfStudioRenderer: renderer } = window.studio;
    document.body.style.cssText = "margin:0;background:#1b1b1e";
    const canvas = document.body.appendChild(document.createElement("canvas"));
    canvas.width = 1280;
    canvas.height = 640;
    const gl = canvas.getContext("webgl2", { preserveDrawingBuffer: true });
    if (!gl || !renderer.attachScreenGlContext(gl)) throw Error(renderer.getShaderError() || "WebGL2 unavailable");
    const rig = new KeystaveCameraRig3D({ yaw: -0.14, pitch: 0.72, lookAtX: 0, lookAtY: 0, lookAtZ: 16, orthoBlend: 1 });
    const colors = ["evidence", "claim", "question", "option", "decision", "outcome", "principle", "goal"]
      .map((cls) => palette[cls].slice(1));
    const zoom = 3.6;
    const nodes = [];
    const order = [3, 0, 5, 4, 1, 2, 6, 7];
    for (let row = 0; row < 4; row++) {
      for (const [col, arch] of order.entries()) {
        const x = 160 * (col - 3.5) / zoom;
        // The rig already looks at the models' center height (z = 16).
        const y = 160 * (row - 1.5) / (zoom * rig.sinPitch);
        nodes.push({
          wx: x * rig.cosYaw + y * rig.sinYaw, wy: -x * rig.sinYaw + y * rig.cosYaw, wz: 0,
          archetypeCode: arch + (row % 2) * 16, statusRgb: colors[arch].match(/../g).map((s) => parseInt(s, 16) / 255),
          isFocused: row >= 2, isHovered: false, isStale: false, inSpotlight: true, animPhase: 0,
          // Maximum idle weight from gpuScene3d must leave the pigment unchanged.
          emphasisMix: row >= 2 ? 1 : 0.08,
        });
      }
    }
    const scene = {
      pixelWidth: canvas.width, pixelHeight: canvas.height, dpr: 1, panX: 640, panY: 320, zoom, rig,
      styles: { backdrop3d: "flagstone", territory3d: "carbon", sculpture3d: "plaster" },
      animTick: 0, slabs: [], nodes,
    };
    const draw = (material) => {
      gl.clear(gl.COLOR_BUFFER_BIT);
      scene.styles.material = material;
      if (!renderer.renderNodesPass(null, scene)) throw Error(renderer.getShaderError() || "render failed");
    };
    const readCell = (_, i) => {
      const pixels = new Uint8Array(160 * 160 * 4);
      gl.readPixels((i % 8) * 160, (3 - Math.floor(i / 8)) * 160, 160, 160, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      return pixels;
    };
    draw(customMaterial);
    const custom = nodes.map(readCell);
    draw(undefined); // Keep the saved comparison on the default theme.
    const surfaces = nodes.map(readCell);
    return surfaces.map((pixels, i) => {
      const changed = (other, j) => Math.abs(pixels[j] - other[j]) + Math.abs(pixels[j + 1] - other[j + 1])
        + Math.abs(pixels[j + 2] - other[j + 2]) > 4;
      let solid = 0, red = 0, glow = 0, tinted = 0, recolored = 0;
      for (let j = 0; j < pixels.length; j += 4) {
        const a = pixels[j + 3];
        if (a === 255) {
          solid++;
          if (changed(custom[i], j)) recolored++;
          if (i >= 16 && changed(surfaces[i - 16], j)) tinted++;
          if (pixels[j] > 150 && pixels[j + 1] < 80 && pixels[j + 2] < 110) red++;
        } else if (a > 3 && a < 60) glow++;
      }
      return { solid, red, glow, tinted, recolored };
    });
  }, { palette: NODE_CLASS_COLORS, customMaterial });
  await page.screenshot({ path: path.join(output, "node-forms.png") });
  for (const [i, cell] of counts.entries()) {
    assert.ok(cell.solid > 800, "missing model " + i);
    if (Math.floor(i / 8) % 2) assert.ok(cell.red > 6, "missing solid cut " + i);
    else assert.equal(cell.red, 0, "unexpected cut " + i);
    if (i >= 16) {
      const base = counts[i - 16];
      assert.ok(cell.recolored > 20, "body highlight override ignored " + i);
      assert.ok(cell.glow > base.glow + 200, "missing backlight " + i);
      assert.ok(Math.abs(cell.red - base.red) < 5, "cut changed with selection " + i);
      assert.ok(cell.tinted / cell.solid < 0.01, "backlight covers solid material " + i);
    } else assert.equal(cell.recolored, 0, "body highlight override changed resting pigment " + i);
  }
  console.log("32 WebGL2 node states passed", output);
} finally {
  await browser.close();
}
