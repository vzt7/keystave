// Canvas2D fallback. Build the eight extruded profiles once, then project their cached facets
// through the same camera as the SDF pass. Coordinates are in model units (right, up, front).
import type { KeystaveCameraRig3D, ProjectedVertex3D } from "./cameraRig3d.ts";
import { resolveWhatIfBranchVisualToken } from "./diffAndWhatIf.ts";
import {
  NODE_FORM_ARCHETYPES,
  NODE_FORM_PLACEMENT,
  NODE_FORM_TOP_Z,
  type NodeMeshArchetypeId,
} from "./sdf/nodeForms.ts";

type Point = [number, number];
type Vertex = [number, number, number];
type Ink = "body" | "paper" | "pages" | "bronze" | "handle" | "cut";
type Face = { indices: number[]; ink: Ink; shade: number };

export interface Prebuilt3DMeshAsset {
  id: NodeMeshArchetypeId;
  vertices: Vertex[];
  faces: Face[];
}

const rad = Math.PI / 180;

function arc(x: number, y: number, r: number, from = 0, to = 360, steps = 16): Point[] {
  return Array.from({ length: steps + (Math.abs(to - from) < 360 ? 1 : 0) }, (_, i) => {
    const a = (from + (to - from) * i / steps) * rad;
    return [x + r * Math.cos(a), y + r * Math.sin(a)];
  });
}

function rect(x: number, y: number, w: number, h: number): Point[] {
  return [[x - w, y - h], [x + w, y - h], [x + w, y + h], [x - w, y + h]];
}

function rotate(x: number, y: number, degrees: number): Point {
  const c = Math.cos(degrees * rad);
  const s = Math.sin(degrees * rad);
  return [x * c - y * s, x * s + y * c];
}

// Clip the profile, keeping the edge on the plane. Its extrusion closes the cut with a rose face.
function clip(points: Point[], distance: (p: Point) => number, side: number): Point[] {
  const result: Point[] = [];
  let prev = points[points.length - 1]!;
  let a = distance(prev) * side;
  for (const p of points) {
    const b = distance(p) * side;
    if ((a < 0) !== (b < 0)) {
      const t = a / (a - b);
      result.push([prev[0] + t * (p[0] - prev[0]), prev[1] + t * (p[1] - prev[1])]);
    }
    if (b >= 0) result.push(p);
    prev = p;
    a = b;
  }
  return result;
}

function buildForm(id: NodeMeshArchetypeId, broken: boolean): Prebuilt3DMeshAsset {
  const { size, brokenSize, center } = NODE_FORM_PLACEMENT[id];
  const scale = broken ? brokenSize : size;
  const vertices: Vertex[] = [];
  const faces: Face[] = [];
  const angle = Math.atan(0.66) + 12 * rad;
  function distance([x, y]: Point) {
    switch (id) {
      case "fact_ashlar": return y + 0.674 * x - 0.06;
      case "note_prism": return x - 0.172;
      case "idea_capsule": return Math.sin(angle) * x + Math.cos(angle) * (y - 0.394) - 0.095;
      case "decision_stave": return x - 0.721 - 0.25 * y;
      case "goal_beacon": return y + 0.542 * x;
      default: return x;
    }
  }
  function vertex([x, y]: Point, z: number, side: number) {
    // Undo the object's local rotations before placing it in the home camera's coordinate frame.
    let tilt = 0;
    switch (id) {
      case "fact_ashlar":
        [x, y] = rotate(x - 0.17, y - 0.17, 8);
        x += side * 0.117;
        y += side * 0.115;
        tilt = -12;
        break;
      case "note_prism":
        x += side * 0.176;
        y -= side * 0.016;
        tilt = -7;
        break;
      case "idea_capsule":
        if (side > 0) {
          x += 0.149 * Math.cos(angle) - 0.1788 * 0.191 * Math.sin(angle);
          y -= 0.149 * Math.sin(angle) + 0.1788 * 0.191 * Math.cos(angle);
          z -= 0.1788;
        }
        tilt = -11;
        break;
      case "option_frame":
        [x, y] = rotate(x, y + 0.46, -side * 11);
        x += side * 0.219;
        y -= 0.46 + side * 0.083;
        break;
      case "decision_stave":
        [x, y] = rotate(x - 0.721, y, -side * 8.7);
        [x, y] = rotate(x + 0.285 + side * 0.159, y - side * 0.045, -38);
        y *= 0.92;
        tilt = -10;
        break;
      case "outcome_plinth":
        [x, z] = rotate(x, z, 9);
        x += side * 0.183;
        y -= side * 0.025;
        break;
      case "principle_keystone":
        y += Math.abs(x) * 0.28 - 0.14;
        x += side * 0.157;
        tilt = 23;
        break;
      case "goal_beacon":
        x += side * 0.121;
        y += side * 0.144;
        tilt = -12;
        break;
    }
    [y, z] = rotate(y, z, tilt);
    [x, z] = rotate(x, z, 24);
    [y, z] = rotate(y, z, -11);
    [x, z] = rotate(x, z, 8);
    vertices.push([x * scale, z * scale, y * scale + center]);
    return vertices.length - 1;
  }

  function extrude(profile: Point[], back: number, front: number, ink: Ink = "body") {
    for (const side of broken ? [-1, 1] : [0]) {
      const points = side ? clip(profile, distance, side) : profile;
      if (points.length < 3) continue;
      const far = points.map((p) => vertex(p, back, side));
      const near = points.map((p) => vertex(p, front, side));
      faces.push({ indices: far, shade: 0.75, ink }, { indices: near, shade: 0.9, ink });
      for (let i = 0; i < points.length; i++) {
        const j = (i + 1) % points.length;
        const a = points[i]!, b = points[j]!;
        const cut = side && Math.abs(distance(a)) < 1e-6 && Math.abs(distance(b)) < 1e-6;
        const shade = 0.82 + 0.22 * Math.cos(Math.atan2(b[1] - a[1], b[0] - a[0]) - Math.PI);
        faces.push({ indices: [far[i]!, far[j]!, near[j]!, near[i]!], shade, ink: cut ? "cut" : ink });
      }
    }
  }

  switch (id) {
    case "fact_ashlar":
      extrude([
        [-0.65, -0.65], ...arc(0, -0.57, 0.29, 196, -16, 9), [0.65, -0.65],
        ...arc(0.81, 0, 0.26, -128, 128, 10), [0.65, 0.65],
        ...arc(0, 0.81, 0.26, -38, 218, 10), [-0.65, 0.65],
        ...arc(-0.57, 0, 0.29, 106, -106, 9),
      ], -0.125, 0.125);
      break;
    case "note_prism":
      extrude([
        ...arc(-0.6, -0.11, 0.325, 180, 270, 4), [-0.36, -0.88], [-0.12, -0.435],
        ...arc(0.6, -0.11, 0.325, 270, 360, 4), ...arc(0.6, 0.45, 0.325, 0, 90, 4),
        ...arc(-0.6, 0.45, 0.325, 90, 180, 4),
      ], -0.275, 0.275);
      for (const x of [-0.36, 0, 0.36]) extrude(arc(x, 0.17, 0.092), 0.276, 0.308, "paper");
      break;
    case "idea_capsule":
      // Separate quadrants avoid making a bridge across the opening when clipping the curve twice.
      for (const [a, b] of [[-60, 90], [90, 180]] as const) {
        extrude([...arc(0, 0.394, 0.578, a, b), ...arc(0, 0.394, 0.258, b, a)], -0.205, 0.205);
      }
      extrude([[0.13, 0.17], [-0.16, 0], [-0.16, -0.4], [0.16, -0.4], [0.16, -0.19], [0.38, -0.08]], -0.2, 0.2);
      extrude(arc(0, -0.798, 0.208), -0.14, 0.14);
      break;
    case "option_frame": {
      const arm: Point[] = [[0.18, -0.92], [0.18, -0.1], [0.54, 0.26], [0.77, 0.04], [0.9, 0.87], [0.08, 0.76], [0.3, 0.53]];
      extrude([...arm, [0, 0.2], ...arm.map(([x, y]): Point => [-x, y]).reverse()], -0.21, 0.21);
      break;
    }
    case "decision_stave":
      extrude([[0.27, -0.13], [1.54, -0.19], [1.54, 0.19], [0.27, 0.13]], -0.14, 0.14, "handle");
      extrude(rect(0, 0, 0.375, 0.56), -0.35, 0.35);
      for (const y of [-0.57, 0.57]) extrude(rect(0, y, 0.436, 0.153), -0.41, 0.41);
      break;
    case "outcome_plinth":
      extrude(rect(0, 0, 0.719, 0.612), -0.697, 0.697);
      extrude(rect(0, 0.472, 0.746, 0.174), -0.724, 0.724);
      extrude(rect(0, 0.03, 0.15, 0.65), -0.74, 0.74, "paper");
      extrude(rect(0.38, -0.178, 0.19, 0.12), 0.698, 0.73, "handle");
      break;
    case "principle_keystone":
      for (const s of [-1, 1]) {
        extrude(rect(s * 0.505, -0.17, 0.505, 0.08), -0.72, 0.72, "bronze");
        extrude(rect(s * 0.48, 0.04, 0.48, 0.14), -0.62, 0.62, "pages");
        for (const z of [-0.26, -0.05, 0.16]) extrude(rect(s * 0.47, 0.19, 0.29, 0.012), z, z + 0.045, "bronze");
      }
      break;
    case "goal_beacon":
      extrude(arc(0, 0, 0.886, 0, 360, 24), -0.173, 0.173);
      for (const [i, r] of [0.77, 0.56, 0.336, 0.17].entries()) {
        const z = 0.174 + i * 0.04;
        extrude(arc(0, 0, r, 0, 360, 24), z, z + 0.04, i % 2 ? "paper" : "bronze");
      }
      break;
  }
  return { id, vertices, faces };
}

export const NODE_FORM_MESHES = Object.fromEntries(
  NODE_FORM_ARCHETYPES.map((id) => [id, buildForm(id, false)]),
) as Readonly<Record<NodeMeshArchetypeId, Prebuilt3DMeshAsset>>;

export function buildFalsifiedMeshVariant(asset: Prebuilt3DMeshAsset): Prebuilt3DMeshAsset {
  return buildForm(asset.id, true);
}

export type NodeMeshFamilyId = "plaster" | "frosted" | "boardgame" | "contour";

export const NODE_MESH_FAMILY_IDS: readonly NodeMeshFamilyId[] = ["plaster", "frosted", "boardgame", "contour"];

/** The fallback mesh of a layer form; every family shares the geometry. */
export function resolveNodeMesh(_family: NodeMeshFamilyId, archetype: NodeMeshArchetypeId): Prebuilt3DMeshAsset {
  return NODE_FORM_MESHES[archetype] ?? NODE_FORM_MESHES[NODE_FORM_ARCHETYPES[0]];
}

const falsifiedMeshCache = new Map<NodeMeshArchetypeId, Prebuilt3DMeshAsset>();

/** The fallback mesh for a node: its layer form, cleaved when the node is falsified. */
export function resolveNodeMeshForStatus(
  family: NodeMeshFamilyId,
  archetype: NodeMeshArchetypeId,
  effectiveStatus: string,
): Prebuilt3DMeshAsset {
  const asset = resolveNodeMesh(family, archetype);
  if (effectiveStatus !== "falsified") return asset;
  let broken = falsifiedMeshCache.get(archetype);
  if (!broken) {
    broken = buildFalsifiedMeshVariant(asset);
    falsifiedMeshCache.set(archetype, broken);
  }
  return broken;
}

/** A stale node's ring around the base of its form, as in the SDF status forms. */
export function drawStatusBaseRing(
  ctx: CanvasRenderingContext2D,
  rig: KeystaveCameraRig3D,
  wx: number,
  wy: number,
  wz: number,
  colorHex: string,
  scale = 1.0,
): void {
  const segments = 40;
  ctx.save();
  ctx.strokeStyle = colorHex;
  ctx.lineWidth = 1.4;
  ctx.globalAlpha *= 0.9;
  ctx.beginPath();
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const pt = rig.projectPoint(wx + Math.cos(a) * 8.4 * scale, wy + Math.sin(a) * 8.4 * scale, wz + 0.7 * scale);
    if (i === 0) ctx.moveTo(pt.x, pt.y);
    else ctx.lineTo(pt.x, pt.y);
  }
  ctx.stroke();
  ctx.restore();
}

/** The theme colors a mesh palette starts from before status and what-if colors override them. */
export interface MeshThemeAccent {
  /** Active mainline accent (`accent.primary`). */
  accentHex: string;
  /** Inner glow / crown highlight (`accent.core`). */
  coreHex: string;
}

export interface ThemeMeshMaterialPalette {
  bodyBase: Vertex;
  crownBase: Vertex;
  contactShadowColor: string;
  glow: string | null;
  inks: Record<Ink, Vertex>;
}

function hexToRgbTuple(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, "");
  if (clean.length !== 6) return [160, 160, 170];
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function muted([r, g, b]: Vertex): Vertex {
  const grey = (r * 0.2126 + g * 0.7152 + b * 0.0722) * 0.9;
  return [r * 0.27 + grey * 0.73, g * 0.27 + grey * 0.73, b * 0.27 + grey * 0.73];
}

export function resolveMeshMaterialPalette(
  family: NodeMeshFamilyId,
  themeAccent: MeshThemeAccent,
  effectiveStatus: string,
  branchId: string,
  isFocused: boolean,
  branchColors?: { readonly accentHex: string; readonly textHex: string },
): ThemeMeshMaterialPalette {
  const broken = effectiveStatus === "falsified";
  const branchTint = !broken && effectiveStatus !== "stale" && branchId !== "main";
  const accent = effectiveStatus === "stale" ? "#F59E0B" :
    branchTint ? (branchColors ?? resolveWhatIfBranchVisualToken(branchId)).accentHex :
    themeAccent.accentHex;
  const rgb = hexToRgbTuple(accent);
  const body = broken ? muted(rgb) : rgb;
  const paper: Vertex = family === "frosted" ? [226, 241, 250] : [248, 244, 230];
  const paperInk = broken ? muted(paper) : paper;
  const bronze: Vertex = family === "contour" ? [152, 143, 117] : [175, 128, 72];
  const cut: Vertex = [244, 63, 94];
  return {
    bodyBase: body,
    crownBase: hexToRgbTuple(themeAccent.coreHex),
    contactShadowColor: family === "boardgame" ? "rgba(20, 10, 0, 0.42)" : "rgba(0, 0, 0, 0.42)",
    glow: isFocused ? `rgba(${(broken ? cut : rgb).join(",")},${broken ? 0.16 : 0.32})` : null,
    inks: {
      body,
      paper: paperInk,
      pages: branchTint ? body : paperInk,
      bronze: broken ? muted(bronze) : bronze,
      handle: [body[0] * 0.8, body[1] * 0.83, body[2] * 0.86],
      cut,
    },
  };
}

export function renderPrebuilt3DMesh(
  ctx: CanvasRenderingContext2D,
  rig: KeystaveCameraRig3D,
  asset: Prebuilt3DMeshAsset,
  palette: ThemeMeshMaterialPalette,
  wx: number,
  wy: number,
  wz: number,
  _animTick: number,
  _phase: number,
  scale = 1.0,
): { apexProjected: ProjectedVertex3D; renderedFaceCount: number } {
  const pts = asset.vertices.map(([x, y, z]) =>
    rig.projectPoint(wx + x * scale, wy + y * scale, wz + z * scale),
  );
  const faces = asset.faces.map((face) => ({
    face,
    depth: face.indices.reduce((sum, i) => sum + pts[i]!.depth, 0) / face.indices.length,
  }));
  faces.sort((a, b) => b.depth - a.depth);
  if (palette.glow && ctx.createRadialGradient) {
    const center = rig.projectPoint(wx, wy, wz + NODE_FORM_PLACEMENT[asset.id].center * scale);
    const radius = 30 * center.scale * scale;
    const glow = ctx.createRadialGradient(center.x, center.y, 0, center.x, center.y, radius);
    glow.addColorStop(0, palette.glow);
    glow.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(center.x, center.y, radius, 0, 2 * Math.PI);
    ctx.fill();
  }
  for (const { face: { indices, ink, shade } } of faces) {
    const rgb = palette.inks[ink];
    ctx.fillStyle = `rgb(${rgb.map((v) => Math.round(v * shade)).join(",")})`;
    ctx.beginPath();
    for (const [j, index] of indices.entries()) {
      const pt = pts[index]!;
      if (j === 0) ctx.moveTo(pt.x, pt.y);
      else ctx.lineTo(pt.x, pt.y);
    }
    ctx.closePath();
    ctx.fill();
  }
  return {
    renderedFaceCount: faces.length,
    apexProjected: rig.projectPoint(wx, wy, wz + NODE_FORM_TOP_Z[asset.id] * scale),
  };
}
