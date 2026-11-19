// 3D territory scenery, low-poly islands and node models.
import { buildRoundedRectPerimeter3D, type KeystaveCameraRig3D, shadeHexColor } from "../../cameraRig3d.ts";
import {
  drawStatusBaseRing,
  renderPrebuilt3DMesh,
  resolveMeshMaterialPalette,
  resolveNodeMeshForStatus,
} from "../../meshes3d.ts";
import { selectNodeMeshArchetype } from "../../sdf/nodeForms.ts";
import type { WhatIfBranchDetail } from "../../types.ts";
import type { NodeSpatialLayout } from "../core/types.ts";
import { getWhatIfBranchVisualToken } from "../dock/whatIfModel.ts";
import type { TerritoryLayoutInfo } from "../layout/layoutTypes.ts";
import type {
  WorldCardRelationHitBox,
  WorldCardTooltipHitBox,
  WorldPluginChipHitBox,
  WorldSourceChipHitBox,
  WorldWhatIfChipHitBox,
} from "./canvasTypes.ts";
import { NO_NODE_DECORATORS, type NodeDecoratorLookup } from "./captionDecorations3d.ts";
import { drawMinimalTerritoryCaption3D } from "./captions3d.ts";
import { computeNodeAnimPhase, statusAccentColor } from "./drawPrimitives.ts";
import { sharedCanvasCardPass2D } from "./gl/cardPass.ts";
import { getActiveCanvasGlRuntime } from "./gl/glContext.ts";
import { sharedCanvasGlyphPass } from "./gl/glyphPass.ts";
import { drawNodeSandboxCaption3D } from "./nodeCaption3d.ts";
import type { FrameTheme } from "./theme/frameTheme.ts";
import { getTerritoryPropsPainter } from "./theme/styleRegistry.ts";

/**
 * Subtle, low-relief (`Z = 0..6`) peripheral architectural watermarks rendered on the corners
 * of each territory island (`propAlpha = 0.16..0.28`, with an extra `0.72` attenuation on the
 * top-right `NE` corner so decorative elements never compete with or resemble interactive 3D nodes):
 * - `astrolabe` (深空星图 Deep Cosmos): Low ground-level Astrolabe Calibration Dial + Muted Slate Shards
 * - `bonsai`: Whisper-faint Mist Cushion Wisp + Low Celadon Terrace Shrub (Celestial Sky before the contour map)
 * - `survey` (等高线图 Contour Map): Flat Benchmark Disc + SW Two-Segment Scale Bar
 * - `helipad` (赛博夜城 Cyber Metropolis): Ground-level Chamfered Cyber Hatch Pad + SW Helipad `H`
 * - `courtyard` (砂岩石庭 Sandstone Court): Sunken 2-Step Sandstone Courtyard Plinth + SW Stone Paver
 * - `none`: no scenery
 * Any other id is a painter a bundled plugin registered (`canvas.style`), else the `astrolabe` default.
 */
export function computeTerritoryCornerPropAlpha(focusAlpha: number, isDimmed = false): {
  baseAlpha: number;
  topRightNeAlpha: number;
} {
  const clampedFocus = Math.max(0, Math.min(1, Number.isFinite(focusAlpha) ? focusAlpha : 0));
  const baseAlpha = isDimmed ? 0.06 : 0.16 + clampedFocus * 0.12;
  return {
    baseAlpha,
    topRightNeAlpha: baseAlpha * 0.72,
  };
}

export function drawTerritorySceneProps3D(
  ctx: CanvasRenderingContext2D,
  props: string,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  rig: KeystaveCameraRig3D,
  focusAlpha: number,
  animTick: number,
  isDimmed = false,
  alphaScale = 1.0,
) {
  if (alphaScale <= 0.01) return;
  const gl = getActiveCanvasGlRuntime()?.getGlContext() ?? null;
  if (props === "none") {
    if (!gl) {
      ctx.save();
      ctx.restore();
    }
    return;
  }
  const { baseAlpha, topRightNeAlpha } = computeTerritoryCornerPropAlpha(focusAlpha, isDimmed);
  const propAlpha = baseAlpha * alphaScale;
  const neAlpha = topRightNeAlpha * alphaScale;

  const neX = maxX - 34;
  const neY = minY + 30;
  const swX = minX + 34;
  const swY = maxY - 30;
  const seX = maxX - 36;
  const seY = maxY - 32;

  if (gl && (props === "bonsai" || props === "survey" || props === "helipad" || props === "courtyard" || props === "astrolabe" || !getTerritoryPropsPainter(props))) {
    if (props === "bonsai") {
      const enqueueCloud = (wx: number, wy: number, wz: number, scale: number, a: number) => {
        const c0 = rig.projectPoint(wx, wy, wz);
        const cL = rig.projectPoint(wx - 10 * scale, wy + 3 * scale, wz - 1);
        const cR = rig.projectPoint(wx + 11 * scale, wy - 2.5 * scale, wz - 0.5);
        sharedCanvasCardPass2D.enqueueCircle({
          cx: c0.x,
          cy: c0.y,
          r: 8.8 * scale,
          fillColor: "rgba(136, 184, 196, 0.46)",
          alpha: a,
        });
        sharedCanvasCardPass2D.enqueueCircle({
          cx: cL.x,
          cy: cL.y,
          r: 6.6 * scale,
          fillColor: "rgba(136, 184, 196, 0.46)",
          alpha: a,
        });
        sharedCanvasCardPass2D.enqueueCircle({
          cx: cR.x,
          cy: cR.y,
          r: 7.0 * scale,
          fillColor: "rgba(136, 184, 196, 0.46)",
          alpha: a,
        });
      };
      const bob1 = Math.sin(animTick * 0.9 + minX * 0.01) * 1.5;
      const bob2 = Math.cos(animTick * 0.8 + minY * 0.01) * 1.5;
      enqueueCloud(neX, neY, 2 + bob1, 0.72, neAlpha);
      enqueueCloud(swX, swY, 2 + bob2, 0.76, propAlpha);
      const bCanopy1 = rig.projectPoint(seX + 3.5, seY - 2, 8);
      const bCanopy2 = rig.projectPoint(seX - 3, seY + 1.5, 6);
      sharedCanvasCardPass2D.enqueueCircle({
        cx: bCanopy1.x,
        cy: bCanopy1.y,
        r: 6.4,
        fillColor: "rgba(16, 148, 120, 0.55)",
        alpha: propAlpha,
      });
      sharedCanvasCardPass2D.enqueueCircle({
        cx: bCanopy2.x,
        cy: bCanopy2.y,
        r: 5.1,
        fillColor: "rgba(16, 148, 120, 0.55)",
        alpha: propAlpha,
      });
      return;
    }
    if (props === "survey") {
      // A benchmark disc (NE) and a two-segment scale bar (SW), flat on the deck like map symbols
      const bench = rig.projectPoint(neX, neY, 0.6);
      sharedCanvasCardPass2D.enqueueCircle({
        cx: bench.x,
        cy: bench.y,
        r: 5.6,
        fillColor: "rgba(16, 32, 46, 0.42)",
        borderColor: "rgba(140, 214, 176, 0.52)",
        borderWidth: 0.9,
        alpha: neAlpha,
      });
      sharedCanvasCardPass2D.enqueueCircle({
        cx: bench.x,
        cy: bench.y,
        r: 1.4,
        fillColor: "rgba(140, 214, 176, 0.75)",
        alpha: neAlpha,
      });
      const enqueueBarSegment = (x0: number, x1: number, filled: boolean) => {
        const p0 = rig.projectPoint(x0, swY - 1.6, 0.5);
        const p1 = rig.projectPoint(x1, swY - 1.6, 0.5);
        const p3 = rig.projectPoint(x0, swY + 1.6, 0.5);
        sharedCanvasGlyphPass.enqueueAffineQuad({
          originX: p0.x,
          originY: p0.y,
          axisXx: p1.x - p0.x,
          axisXy: p1.y - p0.y,
          axisYx: p3.x - p0.x,
          axisYy: p3.y - p0.y,
          fillColor: filled ? "rgba(140, 214, 176, 0.55)" : "rgba(16, 32, 46, 0.30)",
          borderColor: "rgba(140, 214, 176, 0.52)",
          borderWidth: 0.8,
          alpha: propAlpha,
        });
      };
      enqueueBarSegment(swX - 14, swX, true);
      enqueueBarSegment(swX, swX + 14, false);
      return;
    }
    if (props === "helipad") {
      const padR = 9.5;
      const ne0 = rig.projectPoint(neX - padR, neY - padR, 0.8);
      const ne1 = rig.projectPoint(neX + padR, neY - padR, 0.8);
      const ne3 = rig.projectPoint(neX - padR, neY + padR, 0.8);
      sharedCanvasGlyphPass.enqueueAffineQuad({
        originX: ne0.x,
        originY: ne0.y,
        axisXx: ne1.x - ne0.x,
        axisXy: ne1.y - ne0.y,
        axisYx: ne3.x - ne0.x,
        axisYy: ne3.y - ne0.y,
        fillColor: "rgba(15, 23, 42, 0.55)",
        borderColor: "rgba(6, 182, 212, 0.42)",
        borderWidth: 0.85,
        alpha: neAlpha,
      });
      const hp0 = rig.projectPoint(swX - 10, swY - 10, 0.6);
      const hp1 = rig.projectPoint(swX + 10, swY - 10, 0.6);
      const hp3 = rig.projectPoint(swX - 10, swY + 10, 0.6);
      sharedCanvasGlyphPass.enqueueAffineQuad({
        originX: hp0.x,
        originY: hp0.y,
        axisXx: hp1.x - hp0.x,
        axisXy: hp1.y - hp0.y,
        axisYx: hp3.x - hp0.x,
        axisYy: hp3.y - hp0.y,
        fillColor: "rgba(15, 23, 42, 0.18)",
        borderColor: "rgba(6, 182, 212, 0.45)",
        borderWidth: 0.9,
        alpha: propAlpha,
      });
      return;
    }
    if (props === "courtyard") {
      const enqueueTier = (wx: number, wy: number, r: number, z0: number, z1: number, color: string, a: number) => {
        const p0 = rig.projectPoint(wx - r, wy - r, z1);
        const p1 = rig.projectPoint(wx + r, wy - r, z1);
        const p3 = rig.projectPoint(wx - r, wy + r, z0);
        sharedCanvasGlyphPass.enqueueAffineQuad({
          originX: p0.x,
          originY: p0.y,
          axisXx: p1.x - p0.x,
          axisXy: p1.y - p0.y,
          axisYx: p3.x - p0.x,
          axisYy: p3.y - p0.y,
          fillColor: color,
          alpha: a,
        });
      };
      enqueueTier(neX, neY, 10, 0, 2.2, "rgba(110, 66, 54, 0.62)", neAlpha);
      enqueueTier(neX, neY, 6.2, 2.2, 4.2, "rgba(133, 82, 67, 0.68)", neAlpha);
      const bp0 = rig.projectPoint(swX, swY - 9, 0.5);
      const bp1 = rig.projectPoint(swX + 9, swY, 0.5);
      const bp3 = rig.projectPoint(swX - 9, swY, 0.5);
      sharedCanvasGlyphPass.enqueueAffineQuad({
        originX: bp0.x,
        originY: bp0.y,
        axisXx: bp1.x - bp0.x,
        axisXy: bp1.y - bp0.y,
        axisYx: bp3.x - bp0.x,
        axisYy: bp3.y - bp0.y,
        fillColor: "rgba(120, 92, 64, 0.30)",
        borderColor: "rgba(196, 160, 112, 0.42)",
        borderWidth: 0.95,
        alpha: propAlpha,
      });
      return;
    }
    // Default `astrolabe` (Deep Cosmos)
    const dialCenter = rig.projectPoint(neX, neY, 1.2);
    sharedCanvasCardPass2D.enqueueBox({
      wx: dialCenter.x - 8.5,
      wy: dialCenter.y - 4.6,
      ww: 17,
      wh: 9.2,
      radius: 4.6,
      fillColor: "rgba(30, 41, 59, 0.58)",
      borderColor: "rgba(100, 116, 139, 0.52)",
      borderWidth: 0.9,
      alpha: neAlpha,
    });
    const floatZ = 4.5 + Math.sin(animTick * 1.1 + minX * 0.02) * 1.2;
    const ast1 = rig.projectPoint(swX, swY, floatZ);
    sharedCanvasGlyphPass.enqueueAffineQuad({
      originX: ast1.x,
      originY: ast1.y - 4.5,
      axisXx: 3.8,
      axisXy: 4.5,
      axisYx: -3.8,
      axisYy: 4.5,
      fillColor: "rgba(56, 189, 248, 0.48)",
      alpha: propAlpha,
    });
    return;
  }

  ctx.save();
  ctx.globalAlpha *= propAlpha;

  if (props === "bonsai") {
    // ── `bonsai`: Whisper-faint Mist Wisp & Low Terrace Bonsai (zero bright floating lantern) ──
    const drawCloudCluster = (wx: number, wy: number, wz: number, scale: number) => {
      const c0 = rig.projectPoint(wx, wy, wz);
      const cL = rig.projectPoint(wx - 10 * scale, wy + 3 * scale, wz - 1);
      const cR = rig.projectPoint(wx + 11 * scale, wy - 2.5 * scale, wz - 0.5);
      ctx.fillStyle = "rgba(42, 98, 116, 0.34)";
      ctx.beginPath();
      ctx.arc(c0.x, c0.y + 2 * scale, 8.5 * scale, 0, Math.PI * 2);
      ctx.arc(cL.x, cL.y + 1.5 * scale, 6.4 * scale, 0, Math.PI * 2);
      ctx.arc(cR.x, cR.y + 1.5 * scale, 6.8 * scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(136, 184, 196, 0.46)";
      ctx.beginPath();
      ctx.arc(c0.x, c0.y, 8.8 * scale, 0, Math.PI * 2);
      ctx.arc(cL.x, cL.y, 6.6 * scale, 0, Math.PI * 2);
      ctx.arc(cR.x, cR.y, 7.0 * scale, 0, Math.PI * 2);
      ctx.fill();
    };

    const bob1 = Math.sin(animTick * 0.9 + minX * 0.01) * 1.5;
    const bob2 = Math.cos(animTick * 0.8 + minY * 0.01) * 1.5;
    ctx.save();
    ctx.globalAlpha *= 0.72;
    drawCloudCluster(neX, neY, 2 + bob1, 0.72);
    ctx.restore();
    drawCloudCluster(swX, swY, 2 + bob2, 0.76);

    // Low Celadon Bonsai Shrub on SE terrace corner (capped at Z <= 8)
    const bBase = rig.projectPoint(seX, seY, 0);
    const bTrunk = rig.projectPoint(seX + 2, seY - 1.5, 6);
    const bCanopy1 = rig.projectPoint(seX + 3.5, seY - 2, 8);
    const bCanopy2 = rig.projectPoint(seX - 3, seY + 1.5, 6);
    ctx.strokeStyle = "rgba(108, 84, 68, 0.65)";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(bBase.x, bBase.y);
    ctx.quadraticCurveTo(bBase.x - 2, (bBase.y + bTrunk.y) * 0.5, bTrunk.x, bTrunk.y);
    ctx.stroke();
    ctx.fillStyle = "rgba(16, 148, 120, 0.55)";
    ctx.beginPath();
    ctx.ellipse(bCanopy1.x, bCanopy1.y, 8.5, 4.2, 0, 0, Math.PI * 2);
    ctx.ellipse(bCanopy2.x, bCanopy2.y, 6.8, 3.4, 0, 0, Math.PI * 2);
    ctx.fill();
  } else if (props === "survey") {
    // ── 等高线图 (Contour Map): benchmark disc (NE) and two-segment scale bar (SW), flat map symbols ──
    const bench = rig.projectPoint(neX, neY, 0.6);
    ctx.save();
    ctx.globalAlpha *= 0.72;
    ctx.fillStyle = "rgba(16, 32, 46, 0.42)";
    ctx.strokeStyle = "rgba(140, 214, 176, 0.52)";
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.arc(bench.x, bench.y, 5.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "rgba(140, 214, 176, 0.75)";
    ctx.beginPath();
    ctx.arc(bench.x, bench.y, 1.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    const drawBarSegment = (x0: number, x1: number, filled: boolean) => {
      const p0 = rig.projectPoint(x0, swY - 1.6, 0.5);
      const p1 = rig.projectPoint(x1, swY - 1.6, 0.5);
      const p2 = rig.projectPoint(x1, swY + 1.6, 0.5);
      const p3 = rig.projectPoint(x0, swY + 1.6, 0.5);
      ctx.fillStyle = filled ? "rgba(140, 214, 176, 0.55)" : "rgba(16, 32, 46, 0.30)";
      ctx.strokeStyle = "rgba(140, 214, 176, 0.52)";
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.lineTo(p3.x, p3.y);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    };
    drawBarSegment(swX - 14, swX, true);
    drawBarSegment(swX, swX + 14, false);
  } else if (props === "helipad") {
    // ── 赛博夜城 (Cyber Metropolis): Ground-level Chamfered Cyber Hatch Pad (NE) & SW Helipad `H` (zero tall NE towers/billboards) ──
    ctx.save();
    ctx.globalAlpha *= 0.72;
    const padR = 9.5;
    const ne0 = rig.projectPoint(neX - padR, neY - padR, 0.8);
    const ne1 = rig.projectPoint(neX + padR, neY - padR, 0.8);
    const ne2 = rig.projectPoint(neX + padR, neY + padR, 0.8);
    const ne3 = rig.projectPoint(neX - padR, neY + padR, 0.8);
    ctx.fillStyle = "rgba(15, 23, 42, 0.55)";
    ctx.strokeStyle = "rgba(6, 182, 212, 0.42)";
    ctx.lineWidth = 0.85;
    ctx.beginPath();
    ctx.moveTo(ne0.x, ne0.y);
    ctx.lineTo(ne1.x, ne1.y);
    ctx.lineTo(ne2.x, ne2.y);
    ctx.lineTo(ne3.x, ne3.y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    const ventL = rig.projectPoint(neX - 5, neY, 1.2);
    const ventR = rig.projectPoint(neX + 5, neY, 1.2);
    ctx.strokeStyle = "rgba(56, 189, 248, 0.35)";
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    ctx.moveTo(ventL.x, ventL.y);
    ctx.lineTo(ventR.x, ventR.y);
    ctx.stroke();
    ctx.restore();

    // Square Chamfered Cyber Helipad `H` on SW Plaza Corner
    const hp0 = rig.projectPoint(swX - 10, swY - 10, 0.6);
    const hp1 = rig.projectPoint(swX + 10, swY - 10, 0.6);
    const hp2 = rig.projectPoint(swX + 10, swY + 10, 0.6);
    const hp3 = rig.projectPoint(swX - 10, swY + 10, 0.6);
    ctx.strokeStyle = "rgba(6, 182, 212, 0.45)";
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(hp0.x, hp0.y);
    ctx.lineTo(hp1.x, hp1.y);
    ctx.lineTo(hp2.x, hp2.y);
    ctx.lineTo(hp3.x, hp3.y);
    ctx.closePath();
    ctx.stroke();
    const hCenter = rig.projectPoint(swX, swY, 0.8);
    ctx.fillStyle = "rgba(6, 182, 212, 0.58)";
    ctx.font = `700 7.5px "JetBrains Mono", monospace`;
    ctx.textAlign = "center";
    ctx.fillText("H", hCenter.x, hCenter.y + 2.8);
    ctx.textAlign = "start";
  } else if (props === "courtyard") {
    // ── 砂岩石庭 (Sandstone Court): Low 2-Step Sunken Sandstone Courtyard Plinth (NE) + SW Stone Paver ──
    const drawStepTier = (wx: number, wy: number, r: number, z0: number, z1: number, color: string) => {
      const p0 = rig.projectPoint(wx - r, wy + r, z0);
      const p1 = rig.projectPoint(wx + r, wy + r, z0);
      const p2 = rig.projectPoint(wx + r, wy - r, z1);
      const p3 = rig.projectPoint(wx - r, wy - r, z1);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.lineTo(p3.x, p3.y);
      ctx.closePath();
      ctx.fill();
    };
    ctx.save();
    ctx.globalAlpha *= 0.72;
    drawStepTier(neX, neY, 10, 0, 2.2, "rgba(110, 66, 54, 0.62)");
    drawStepTier(neX, neY, 6.2, 2.2, 4.2, "rgba(133, 82, 67, 0.68)");
    ctx.restore();

    // Diamond-shaped sandstone paver on the SW corner
    const bp0 = rig.projectPoint(swX, swY - 9, 0.5);
    const bp1 = rig.projectPoint(swX + 9, swY, 0.5);
    const bp2 = rig.projectPoint(swX, swY + 9, 0.5);
    const bp3 = rig.projectPoint(swX - 9, swY, 0.5);
    ctx.fillStyle = "rgba(120, 92, 64, 0.30)";
    ctx.strokeStyle = "rgba(196, 160, 112, 0.42)";
    ctx.lineWidth = 0.95;
    ctx.beginPath();
    ctx.moveTo(bp0.x, bp0.y);
    ctx.lineTo(bp1.x, bp1.y);
    ctx.lineTo(bp2.x, bp2.y);
    ctx.lineTo(bp3.x, bp3.y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else if (props === "none") {
    // No scenery.
  } else if (props !== "astrolabe" && getTerritoryPropsPainter(props)) {
    getTerritoryPropsPainter(props)?.draw({
      ctx,
      rig,
      animTick,
      focusAlpha,
      isDimmed,
      ne: { x: neX, y: neY },
      sw: { x: swX, y: swY },
      se: { x: seX, y: seY },
    });
  } else {
    // ── 深空星图 (Deep Cosmos / Astral Orrery — `astrolabe`, also the default):
    //    Low Ground-Level Astrolabe Calibration Dial (NE) + Muted Slate Shards (SW) (zero tall dish spire or bright orb) ──
    ctx.save();
    ctx.globalAlpha *= 0.72;
    const dialCenter = rig.projectPoint(neX, neY, 1.2);
    const dialAxisA = rig.projectPoint(neX - 8, neY, 1.2);
    const dialAxisB = rig.projectPoint(neX + 8, neY, 1.2);
    ctx.fillStyle = "rgba(30, 41, 59, 0.58)";
    ctx.strokeStyle = "rgba(100, 116, 139, 0.52)";
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.ellipse(dialCenter.x, dialCenter.y, 8.5, 4.6, -0.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.strokeStyle = "rgba(56, 189, 248, 0.38)";
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    ctx.moveTo(dialAxisA.x, dialAxisA.y);
    ctx.lineTo(dialAxisB.x, dialAxisB.y);
    ctx.stroke();
    ctx.restore();

    // SW Corner: Low Muted Astral Slate Shard (capped at Z <= 6, no yellow dots)
    const floatZ = 4.5 + Math.sin(animTick * 1.1 + minX * 0.02) * 1.2;
    const ast1 = rig.projectPoint(swX, swY, floatZ);
    ctx.fillStyle = "rgba(56, 189, 248, 0.48)";
    ctx.beginPath();
    ctx.moveTo(ast1.x, ast1.y - 4.5);
    ctx.lineTo(ast1.x + 3.8, ast1.y);
    ctx.lineTo(ast1.x, ast1.y + 4.5);
    ctx.lineTo(ast1.x - 3.8, ast1.y);
    ctx.closePath();
    ctx.fill();
  }

  ctx.restore();
}

/**
 * Fallback 2D Canvas Territory Slab renderer (used only when WebGL2 is unavailable).
 */
export function drawLowPolySandboxIsland(
  ctx: CanvasRenderingContext2D,
  frame: FrameTheme,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  rig: KeystaveCameraRig3D,
  info: TerritoryLayoutInfo,
  nodeCount: number,
  focusAlpha: number,
  animTick: number,
  isDimmed = false,
  isBeingDragged = false,
) {
  const localW = Math.max(168, maxX - minX);
  const localH = Math.max(160, maxY - minY);
  const maxXClamped = minX + localW;
  const maxYClamped = minY + localH;
  const isPrinciple = info.kind === "principle";
  const slabThickness = 10;
  const basePlateAlpha = isDimmed ? 0.10 : 0.22 + focusAlpha * 0.28;

  const perim3D = buildRoundedRectPerimeter3D(minX, minY, maxXClamped, maxYClamped, 18, 6);
  const topRing = perim3D.map((p) => rig.projectPoint(p.x, p.y, 0));
  const botRing = perim3D.map((p) => rig.projectPoint(p.x, p.y, -slabThickness));
  const shadowRing = perim3D.map((p) =>
    rig.projectPoint(p.x + 6, p.y + 8, -slabThickness - 8),
  );

  const traceProjectedRing = (ring: Array<{ x: number; y: number }>) => {
    if (ring.length === 0) return;
    ctx.beginPath();
    ctx.moveTo(ring[0].x, ring[0].y);
    for (let i = 1; i < ring.length; i++) {
      ctx.lineTo(ring[i].x, ring[i].y);
    }
    ctx.closePath();
  };

  ctx.save();
  ctx.save();
  ctx.globalAlpha = basePlateAlpha * 0.45;
  ctx.fillStyle = "rgba(0, 0, 0, 0.48)";
  traceProjectedRing(shadowRing);
  ctx.fill();
  ctx.restore();

  const wallBaseHex = isDimmed
    ? "#14141A"
    : frame.blend(isPrinciple ? "surface.wallPrinciple" : "surface.wall");

  ctx.save();
  ctx.globalAlpha = basePlateAlpha * 0.94;
  for (let i = 0; i < perim3D.length; i++) {
    const next = (i + 1) % perim3D.length;
    const nx = (perim3D[i].nx + perim3D[next].nx) * 0.5;
    const ny = (perim3D[i].ny + perim3D[next].ny) * 0.5;
    const dotCam = nx * rig.depthAxis[0] + ny * rig.depthAxis[1];
    if (dotCam < 0.08) {
      const camNx = nx * rig.rightAxis[0] + ny * rig.rightAxis[1];
      const shade = 0.86 + camNx * -0.18;
      const wallColor = shadeHexColor(wallBaseHex, shade);
      ctx.fillStyle = wallColor;
      ctx.strokeStyle = wallColor;
      ctx.lineWidth = 0.7;
      ctx.beginPath();
      ctx.moveTo(topRing[i].x, topRing[i].y);
      ctx.lineTo(topRing[next].x, topRing[next].y);
      ctx.lineTo(botRing[next].x, botRing[next].y);
      ctx.lineTo(botRing[i].x, botRing[i].y);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
  }
  ctx.restore();

  ctx.save();
  ctx.globalAlpha = basePlateAlpha;
  ctx.fillStyle = isDimmed
    ? "#121218"
    : frame.blend(isPrinciple ? "surface.deckPrinciple" : "surface.deck");
  traceProjectedRing(topRing);
  ctx.fill();
  ctx.strokeStyle = `rgba(255, 255, 255, ${(isDimmed ? 0.04 : 0.09 + focusAlpha * 0.22).toFixed(3)})`;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();

  drawMinimalTerritoryCaption3D(
    ctx,
    frame,
    minX,
    minY,
    maxXClamped,
    rig,
    info,
    nodeCount,
    focusAlpha,
    isDimmed,
    isBeingDragged,
  );

  void animTick;
  ctx.restore();
}

/**
 * Fallback 2D Canvas Node Model renderer (used only when WebGL2 is unavailable).
 */
export function drawSkeuomorphicLowPolyNodeModel(
  ctx: CanvasRenderingContext2D,
  rig: KeystaveCameraRig3D,
  frame: FrameTheme,
  item: {
    wx: number;
    wy: number;
    wz: number;
    tileX: number;
    tileY: number;
    topX: number;
    topY: number;
    node: NodeSpatialLayout;
    effectiveStatus: string;
    expandMix?: number;
    inspectMix?: number;
  },
  cleanId: string,
  isFocused: boolean,
  isHighlightedEntity: boolean,
  animTick: number,
  isDimmed = false,
  viewportW = 1280,
  viewportH = 800,
  targetSourceChipHitBoxes: WorldSourceChipHitBox[] = [],
  pivotBranches: WhatIfBranchDetail[] = [],
  targetWhatIfChipHitBoxes: WorldWhatIfChipHitBox[] = [],
  targetPluginChipHitBoxes: WorldPluginChipHitBox[] = [],
  targetRelationHitBoxes: WorldCardRelationHitBox[] = [],
  targetTooltipHitBoxes: WorldCardTooltipHitBox[] = [],
  resolveDecorators: NodeDecoratorLookup = NO_NODE_DECORATORS,
) {
  const { wx, wy, wz } = item;
  const phase = computeNodeAnimPhase(cleanId);
  const archetype = selectNodeMeshArchetype(item.node.mesh_shape, item.node.layer);
  const meshFamily = frame.theme.modules.mesh_family;
  const asset = resolveNodeMeshForStatus(meshFamily, archetype, item.effectiveStatus);
  const layerAccentHex = statusAccentColor(
    item.effectiveStatus,
    item.node.branch_id,
    frame.theme.tokens["accent.primary"],
    item.node.layer || item.node.node_type,
  );
  const palette = resolveMeshMaterialPalette(
    meshFamily,
    { accentHex: layerAccentHex, coreHex: frame.theme.tokens["accent.core"] },
    item.effectiveStatus,
    item.node.branch_id,
    !isDimmed && (isFocused || isHighlightedEntity),
    getWhatIfBranchVisualToken(item.node.branch_id),
  );

  // Soft radial Gaussian contact shadow instead of a hard polygon
  const shadowPt = rig.projectPoint(wx + 2, wy + 3, 0);
  const grad = ctx.createRadialGradient(
    shadowPt.x,
    shadowPt.y,
    2,
    shadowPt.x,
    shadowPt.y,
    28,
  );
  grad.addColorStop(0, isDimmed ? "rgba(0, 0, 0, 0.18)" : palette.contactShadowColor);
  grad.addColorStop(1, "rgba(0, 0, 0, 0.0)");
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(shadowPt.x, shadowPt.y, 28, 0, Math.PI * 2);
  ctx.fill();

  if (item.effectiveStatus === "stale" && !isDimmed) {
    drawStatusBaseRing(ctx, rig, wx, wy, wz, layerAccentHex);
  }
  renderPrebuilt3DMesh(ctx, rig, asset, palette, wx, wy, wz, animTick, phase, 1.0);
  drawNodeSandboxCaption3D(
    ctx,
    frame,
    item,
    cleanId,
    isFocused,
    isHighlightedEntity,
    isDimmed,
    viewportW,
    viewportH,
    targetSourceChipHitBoxes,
    pivotBranches,
    targetWhatIfChipHitBoxes,
    targetPluginChipHitBoxes,
    targetRelationHitBoxes,
    targetTooltipHitBoxes,
    resolveDecorators,
  );
}
