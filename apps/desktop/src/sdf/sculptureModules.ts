// Built-ins share the semantic forms and vary the contact base and theme finish.
import { NODE_FORM_ARCHETYPES, NODE_FORM_PLACEMENT } from "./nodeForms.ts";
import type { SdfSculptureModule } from "./styleTypes.ts";

export const NODE_LAYER_FORM_GLSL = `// Shared SDF geometry. X points right, Y up, Z toward the front of each object.
// Each evaluation returns (distance, material). A closed cut gets its own opaque material.
const int KS_ARCH_COUNT = ${NODE_FORM_ARCHETYPES.length};
const vec3 KS_PLACEMENT[KS_ARCH_COUNT] = vec3[KS_ARCH_COUNT](
  ${NODE_FORM_ARCHETYPES.map((id) => {
    const { size, brokenSize, center } = NODE_FORM_PLACEMENT[id];
    return `vec3(${size.toFixed(1)}, ${brokenSize.toFixed(1)}, ${center.toFixed(1)})`;
  }).join(",\n  ")}
);

vec3 ksX(vec3 p, float degreesX) {
  p.yz = rot2D(radians(-degreesX)) * p.yz;
  return p;
}
vec3 ksY(vec3 p, float degreesY) {
  p.xz = rot2D(radians(degreesY)) * p.xz;
  return p;
}
vec3 ksZ(vec3 p, float degreesZ) {
  p.xy = rot2D(radians(-degreesZ)) * p.xy;
  return p;
}

float ksCorner(vec2 d) {
  return min(max(d.x, d.y), 0.0) + length(max(d, 0.0));
}
float ksExtrude(float profile, float z, float halfDepth, float bevel) {
  return ksCorner(vec2(profile, abs(z) - halfDepth) + bevel) - bevel;
}
float ksTriangle(vec2 p, float halfWidth, float bottom, float top) {
  vec2 n = normalize(vec2(top - bottom, halfWidth));
  return max(dot(vec2(abs(p.x), p.y - top), n), bottom - p.y);
}

// Piecewise linear chip with two corners, fading into the plane at either end.
float ksNotch(float x, float width) {
  float u = clamp(x / width, -1.0, 1.0);
  return u < -0.32 ? (u + 1.0) / 0.68 : u < 0.26 ? 1.0 - (u + 0.32) / 0.29 : (u - 1.0) / 0.74;
}
vec2 ksSlice(vec2 body, float plane, float edge) {
  float h = clamp(0.5 + 0.5 * (body.x - plane) / edge, 0.0, 1.0);
  float d = mix(plane, body.x, h) + edge * h * (1.0 - h);
  return vec2(d, plane >= body.x - 1.1 * edge ? 8.0 : body.y);
}

float ksPuzzle(vec2 p) {
  float d = ksCorner(abs(p) - 0.572) - 0.084;
  d = min(d, min(length(p - vec2(0, 0.813)), length(p - vec2(0.813, 0))) - 0.263);
  return max(d, 0.291 - min(length(p + vec2(0, 0.573)), length(p + vec2(0.573, 0))));
}

float ksBubble(vec2 p) {
  return ksCorner(abs(p - vec2(0, 0.171)) - vec2(0.603, 0.281)) - 0.326;
}

float ksHook(vec2 p) {
  vec2 a = p - vec2(0, 0.394);
  vec2 end = a - vec2(0.209, -0.362);
  float arc = (a.y >= 0.0 || dot(a, vec2(0.866, 0.5)) >= 0.0)
    ? abs(length(a) - 0.418) : min(length(a + vec2(0.418, 0)), length(end));
  vec2 arm = vec2(-0.209, -0.125);
  float joinDist = length(end - arm * clamp(dot(end, arm) / dot(arm, arm), 0.0, 1.0));
  return min(min(arc, joinDist), length(vec2(p.x, max(0.0, abs(p.y + 0.194) - 0.101)))) - 0.16;
}

float ksFork(vec3 p) {
  p.x = abs(p.x);
  float stem = sdRoundBox(p - vec3(0, -0.392, 0), vec3(0.183, 0.532, 0.208), 0.043);
  vec2 axis = vec2(0.578, 0.570);
  vec2 v = p.xy - vec2(0.289, 0.237);
  vec2 u = normalize(axis);
  vec2 arm = abs(vec2(dot(v, u), dot(v, vec2(-u.y, u.x))));
  float shaft = ksCorner(arm - vec2(length(axis) * 0.5 - 0.109, 0.058)) - 0.109;
  vec3 q = ksZ(p - vec3(0.564, 0.514, 0), 45.0);
  float tip = ksTriangle(q.xy, 0.466, -0.179, 0.466);
  return min(stem, min(ksExtrude(shaft, p.z, 0.208, 0.036), ksExtrude(tip, p.z, 0.213, 0.034)));
}

// side == 0 evaluates the complete sculpture once. Only falsified nodes visit both signed halves.
vec2 ksPiece(vec3 p, int arch, float side) {
  bool broken = side != 0.0;
  if (arch == 0) { // evidence: diagonal through the center of the puzzle
    vec3 pivot = vec3(-0.144, -0.181, -0.038);
    vec3 q = ksZ(p - pivot - vec3(0.117, 0.115, 0) * side, -2.75 * side) + pivot;
    q = ksZ(ksX(q, 12.0), -8.0) + vec3(0.17, 0.17, 0);
    vec2 piece = vec2(ksExtrude(ksPuzzle(q.xy), q.z, 0.125, 0.034), 1);
    if (!broken) return piece;
    float along = (q.x - 0.674 * q.y) * 0.8293;
    float cut = (q.y + 0.674 * q.x - 0.06) * 0.8293 - 0.084 * ksNotch(along - 0.03, 0.532);
    return ksSlice(piece, -side * cut * 0.76, 0.023);
  }
  if (arch == 1) { // claim: split between the second and third dots
    vec3 center = vec3(0, 0.17, 0);
    vec3 q = ksZ(p - center - vec3(0.176, -0.016, -0.018) * side, 3.2 * side) + center;
    q = ksX(q, 7.0);
    float bubble = ksExtrude(ksBubble(q.xy), q.z, 0.277, 0.088);
    float tail = ksExtrude(ksTriangle(vec2(q.x + 0.356, -q.y), 0.336, 0.26, 0.881), q.z, 0.195, 0.029);
    vec2 dotPos = vec2(abs(q.x) > 0.18 ? abs(q.x) - 0.36 : q.x, q.y - 0.17);
    vec2 piece = opMatMin(vec2(min(bubble, tail), 1), vec2(ksExtrude(length(dotPos) - 0.092, q.z - 0.278, 0.024, 0.018), 7));
    if (!broken) return piece;
    float cut = q.x - 0.172 - 0.097 * q.z - 0.067 * ksNotch(q.y - 0.181, 0.444);
    return ksSlice(piece, -side * cut * 0.823, 0.022);
  }
  if (arch == 2) { // question: slide along the cut, retaining the arc and its original dot
    vec3 q = ksX(p, 11.0);
    float angle = atan(0.66) + radians(12.0);
    vec3 n = vec3(sin(angle), cos(angle), -0.191);
    if (side > 0.0) {
      q.xy -= 0.149 * vec2(n.y, -n.x) + n.xy * (0.1788 * n.z);
      q.z += 0.1788;
    }
    float hook = ksExtrude(ksHook(q.xy), q.z, 0.206, 0.048);
    vec2 piece = vec2(min(hook, length(q + vec3(0, 0.798, 0)) - 0.208), 1);
    if (!broken) return piece;
    float cut = dot(q - vec3(0, 0.394, 0), n) - 0.095;
    return ksSlice(piece, -side * cut * 0.976, 0.010);
  }
  if (arch == 3) { // option: a torn stem with two independently tipped arrows
    vec3 pivot = vec3(0, -0.46, 0);
    vec3 q = ksZ(p - pivot - vec3(0.219, -0.083, 0) * side, 11.0 * side) + pivot;
    vec2 piece = vec2(ksFork(q), 1);
    if (!broken) return piece;
    float cut = q.x - 0.084 * ksNotch(q.y + 0.252, 0.493) - 0.065 * q.z;
    return ksSlice(piece, -side * cut * 0.806, 0.019);
  }
  if (arch == 4) { // decision: break the tapered handle, keeping the head whole
    vec3 q = ksZ(ksX(p, 10.0), 38.0);
    q.x += 0.436;
    if (broken) {
      q.x -= 0.721;
      q = ksY(ksZ(q - vec3(0.159, -0.045, 0) * side, 8.7 * side), -4.0 * side);
      q.x += 0.721;
    }
    float shaft = (length(q.yz) - 0.162 - 0.046875 * (q.x - 0.9)) * 0.9989;
    vec2 piece = vec2(ksExtrude(shaft, q.x - 0.9, 0.64, 0.076), 11);
    if (broken) {
      float cut = q.x - 0.721 - 0.296 * q.z + 0.066 * ksNotch(q.y, 0.177) - 0.25 * q.y;
      piece = ksSlice(piece, -side * cut * 0.53, 0.029);
      if (side > 0.0) return piece;
    }
    float r = length(q.xz);
    float head = min(ksExtrude(r - 0.375, q.y, 0.56, 0.069), ksExtrude(r - 0.436, abs(q.y) - 0.569, 0.153, 0.069));
    return opMatMin(piece, vec2(head, 1));
  }
  if (arch == 5) { // outcome: ribbon, lid and box are sliced together
    vec3 q = ksY(ksZ(p - vec3(0.183, -0.025, -0.041) * side, 4.0 * side), 9.0);
    float box = min(sdRoundBox(q, vec3(0.719, 0.612, 0.697), 0.064),
      sdRoundBox(q - vec3(0, 0.472, 0), vec3(0.746, 0.174, 0.724), 0.045));
    float tape = min(sdRoundBox(q, vec3(0.15, 0.619, 0.707), 0.022),
      sdRoundBox(q - vec3(0, 0.47, 0), vec3(0.15, 0.211, 0.736), 0.022));
    vec2 piece = opMatMin(vec2(box, 1), vec2(tape, 7));
    piece = opMatMin(piece, vec2(sdRoundBox(q - vec3(0.38, -0.178, 0.694), vec3(0.199, 0.124, 0.021), 0.017), 10));
    if (!broken) return piece;
    float cut = q.x - 0.285 * q.z - 0.097 * q.y - 0.128 * ksNotch(q.y + 0.28 * q.z, 0.67);
    return ksSlice(piece, -side * cut * 0.68, 0.029);
  }
  if (arch == 6) { // principle: open leaves, lines and bookmark, split down the binding
    vec3 a = ksY(ksZ(p - vec3(0.157, -0.026, 0.012) * side, 2.7 * side), -3.3 * side);
    a = ksX(a, -23.0);
    a.y += 0.14;
    vec3 q = ksZ(vec3(abs(a.x), a.yz), -16.0);
    vec2 piece = vec2(sdRoundBox(q - vec3(0.477, -0.169, -0.01), vec3(0.536, 0.082, 0.723), 0.039), 9);
    piece = opMatMin(piece, vec2(sdRoundBox(q - vec3(0.481, 0.04, 0), vec3(0.479, 0.136, 0.622), 0.043), 1));
    piece = opMatMin(piece, vec2(sdRoundBox(q - vec3(0.493, 0.182, 0), vec3(0.449, 0.031, 0.615), 0.024), 7));
    vec3 line = q - vec3(0.474, 0.211, -0.056);
    line.z -= 0.208 * clamp(round(line.z / 0.208), -1.0, 1.0);
    piece = opMatMin(piece, vec2(sdRoundBox(line, vec3(0.29, 0.013, 0.025), 0.011), 13));
    if (a.x < 0.0) piece = opMatMin(piece, vec2(sdRoundBox(q - vec3(0.237, 0.089, 0.60), vec3(0.089, 0.014, 0.295), 0.011), 12));
    if (!broken) return piece;
    piece = opMatMin(piece, vec2(sdRoundBox(a - vec3(0, 0.014, 0), vec3(0.098, 0.188, 0.611), 0.021), 1));
    float cut = a.x - 0.087 * ksNotch(a.z, 0.55) - 0.126 * a.y;
    return ksSlice(piece, -side * cut * 0.837, 0.023);
  }

  // goal: stepped bullseye visible on both sides
  vec3 q = ksX(ksZ(p - vec3(0.121, 0.144, -0.04) * side, -2.6 * side), 12.0);
  float r = length(q.xy);
  float z = abs(q.z);
  vec2 piece = vec2(ksExtrude(r - 0.886, z, 0.173, 0.064), 1);
  piece = opMatMin(piece, vec2(ksExtrude(r - 0.77, z - 0.152, 0.064, 0.033), 9));
  piece = opMatMin(piece, vec2(ksExtrude(r - 0.56, z - 0.212, 0.046, 0.022), 7));
  piece = opMatMin(piece, vec2(ksExtrude(r - 0.336, z - 0.25, 0.041, 0.021), 9));
  piece = opMatMin(piece, vec2(ksExtrude(r - 0.17, z - 0.281, 0.045, 0.021), 7));
  if (!broken) return piece;
  float cut = (q.y + 0.542 * q.x) * 0.878 - 0.168 * q.z - 0.137 * ksNotch(0.878 * (q.x - 0.542 * q.y), 0.596);
  return ksSlice(piece, -side * cut * 0.738, 0.021);
}

vec2 ksLayerForm(vec3 p, int arch, float bob) {
  bool broken = int(v_posType.w + 0.5) / KS_ARCH_COUNT == 2;
  vec3 dims = KS_PLACEMENT[arch];
  float size = broken ? dims.y : dims.x;
  p.z -= dims.z;
  // Fixed world orientation: the home rig (-8°, 46°) sees the design view (24°, 35°).
  vec3 q = ksY(ksX(ksY(p.xzy / size, 8.0), 11.0), 24.0);
  vec2 form = vec2(1e4, 1);
  for (int i = 0; i < 2; ++i) {
    float side = broken ? float(i * 2 - 1) : 0.0;
    form = opMatMin(form, ksPiece(q, arch, side));
    if (!broken) break;
  }
  return vec2(form.x * size, form.y);
}

// Compute once before the per-theme dispatch to avoid inlining the whole model into each pedestal.
vec2 ksSharedForm;
`;

/** A module chunk: the shared form on the module's slimmed pedestal (`pedestal` is GLSL returning a zoned vec2). */
function pedestalChunk(comment: string, pedestal: string): string {
  return `// ${comment}
vec2 KS_FN(vec3 p, int arch, float time, float phase, float bob) {
${pedestal}
  return opMatMin(ksSharedForm, base);
}
`;
}

export const BUILTIN_SCULPTURE_MODULES: readonly SdfSculptureModule[] = [
  {
    id: "orrery",
    slot: "sculpture3d",
    chunk: {
      key: "sculpture.orrery",
      glsl: pedestalChunk(
        "cosmos: slim octagonal instrument coaster inside a fine dial ring",
        `  vec2 base = opMatMin(
    vec2(sdOctPrism(p - vec3(0.0, 0.0, 0.65), 7.0, 0.65), 3.0),
    vec2(sdTorus(p - vec3(0.0, 0.0, 0.38), vec2(7.7, 0.22)), 6.0)
  );`,
      ),
    },
    // Brushed titanium with a cool sky rim
    material: {
      bodyIdle: [0.38, 0.45, 0.56],
      bodyEmphasis: [0.58, 0.65, 0.75],
      sky: [0.46, 0.78, 0.98],
      ground: [0.16, 0.20, 0.28],
      roughness: 0.24,
      metallic: 0.48,
      subsurface: 0.24,
    },
  },
  {
    id: "terrace",
    slot: "sculpture3d",
    chunk: {
      key: "sculpture.terrace",
      glsl: pedestalChunk(
        "sky: slim stepped contour coaster, two stacked basalt discs",
        `  vec2 base = vec2(
    min(
      sdCappedCylinder(p - vec3(0.0, 0.0, 0.38), 7.2, 0.38),
      sdCappedCylinder(p - vec3(0.0, 0.0, 0.95), 6.3, 0.3)
    ) - 0.06,
    3.0
  );`,
      ),
    },
    // Matte celadon, like a tinted relief map
    material: {
      bodyIdle: [0.46, 0.62, 0.56],
      bodyEmphasis: [0.62, 0.8, 0.72],
      sky: [0.8, 0.86, 0.72],
      ground: [0.16, 0.24, 0.26],
      roughness: 0.42,
      metallic: 0.06,
      subsurface: 0.22,
    },
  },
  {
    id: "mainframe",
    slot: "sculpture3d",
    chunk: {
      key: "sculpture.mainframe",
      glsl: pedestalChunk(
        "metropolis: slim square circuit coaster with a raised trace rim",
        `  float trace = max(
    sdRoundBox(p - vec3(0.0, 0.0, 1.35), vec3(7.0, 7.0, 0.14), 0.1),
    -sdRoundBox(p - vec3(0.0, 0.0, 1.35), vec3(6.4, 6.4, 0.45), 0.1)
  );
  vec2 base = opMatMin(vec2(sdRoundBox(p - vec3(0.0, 0.0, 0.62), vec3(7.0, 7.0, 0.62), 0.24), 3.0), vec2(trace, 4.0));`,
      ),
    },
    // Anodized slate-violet ceramic with a neon sky
    material: {
      bodyIdle: [0.36, 0.34, 0.56],
      bodyEmphasis: [0.56, 0.52, 0.78],
      sky: [0.66, 0.58, 1.0],
      ground: [0.14, 0.11, 0.26],
      roughness: 0.22,
      metallic: 0.46,
      subsurface: 0.28,
    },
  },
  {
    id: "obelisk",
    slot: "sculpture3d",
    chunk: {
      key: "sculpture.obelisk",
      glsl: pedestalChunk(
        "oasis: slim two-step sandstone plinth",
        `  vec2 base = vec2(
    min(
      sdRoundBox(p - vec3(0.0, 0.0, 0.42), vec3(7.2, 7.2, 0.42), 0.2),
      sdRoundBox(p - vec3(0.0, 0.0, 1.05), vec3(6.35, 6.35, 0.3), 0.2)
    ),
    3.0
  );`,
      ),
    },
    // Warm sandstone with a patinated turquoise sky
    material: {
      bodyIdle: [0.46, 0.43, 0.36],
      bodyEmphasis: [0.64, 0.58, 0.48],
      sky: [0.34, 0.82, 0.74],
      ground: [0.22, 0.19, 0.16],
      roughness: 0.36,
      metallic: 0.16,
      subsurface: 0.26,
    },
  },
  {
    id: "plaster",
    slot: "sculpture3d",
    chunk: {
      key: "sculpture.plaster",
      glsl: `vec2 KS_FN(vec3 p, int arch, float time, float phase, float bob) {
  return ksSharedForm;
}`,
    },
    // Matte architectural plaster on a slate plate
    material: {
      bodyIdle: [0.80, 0.79, 0.76],
      bodyEmphasis: [0.90, 0.89, 0.86],
      sky: [0.85, 0.85, 0.88],
      ground: [0.30, 0.30, 0.32],
      roughness: 0.62,
      metallic: 0,
      subsurface: 0.12,
    },
  },
];
