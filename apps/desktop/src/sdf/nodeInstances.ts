// One RGBA32F texture, three equal height planes in stable graph order.
// Only the integer slot attribute follows the depth permutation. Keep the same
// float precision as the original interleaved VBO, including for HDR pigments.
export const NODE_INSTANCE_GLSL = `
layout(location = 1) in highp uint a_nodeSlot;
uniform highp sampler2D u_nodeData;
uniform highp float u_restOpacity;

void readNode(out vec4 posType, out vec4 colorFocus, out vec3 extra) {
  highp ivec2 size = textureSize(u_nodeData, 0);
  highp int slot = int(a_nodeSlot);
  highp ivec2 cell = ivec2(slot % size.x, slot / size.x);
  highp ivec2 plane = ivec2(0, size.y / 3);
  posType = texelFetch(u_nodeData, cell, 0);
  vec4 pigment = texelFetch(u_nodeData, cell + plane, 0);
  vec4 motion = texelFetch(u_nodeData, cell + plane * 2, 0);
  posType.z += motion.x;
  colorFocus = vec4(pigment.rgb, motion.y);
  // Ordinary background nodes share a fade. Overrides include negative
  // encoded opacity for out-of-document nodes and the brighter neighbors.
  extra = vec3(motion.z > 1.0 ? u_restOpacity : motion.z, pigment.w, motion.w);
}
`;

export class SdfNodePlanes {
  readonly width: number;
  readonly rows: number;
  readonly data: Float32Array;
  private readonly dirty: Uint8Array;
  private readonly owners: object[] = [];
  private readonly versions: number[] = [];

  constructor(capacity: number) {
    this.width = Math.max(256, 2 ** Math.ceil(Math.log2(Math.sqrt(capacity * 3))));
    this.rows = Math.ceil(capacity / this.width);
    this.data = new Float32Array(this.width * this.rows * 3 * 4);
    this.dirty = new Uint8Array(this.rows * 3);
  }

  // Unversioned callers (e.g. standalone renderers) still compare every value.
  needsUpdate(slot: number, owner: object, version: number | undefined) {
    if (version !== undefined && this.owners[slot] === owner && this.versions[slot] === version) {
      return false;
    }
    this.owners[slot] = owner;
    this.versions[slot] = version ?? -1;
    return true;
  }

  private write(slot: number, x: number, y: number, z: number, w: number) {
    const off = slot * 4;
    const a = this.data;
    if (a[off] === Math.fround(x) && a[off + 1] === Math.fround(y) &&
        a[off + 2] === Math.fround(z) && a[off + 3] === Math.fround(w)) return;
    a[off] = x;
    a[off + 1] = y;
    a[off + 2] = z;
    a[off + 3] = w;
    this.dirty[Math.floor(slot / this.width)] = 1;
  }

  update(
    slot: number, wx: number, wy: number, baseZ: number, wz: number, code: number,
    rgb: readonly number[], phase: number, emphasis: number, opacity: number, scale: number,
  ) {
    const plane = this.width * this.rows;
    const base = Math.fround(baseZ);
    const z = Math.fround(wz);
    const lift = Math.fround(z - base);
    // Guard against cancellation when crossing zero. The reconstructed
    // elevation must equal the Float32 value used by the original VBO.
    const relative = Math.fround(base + lift) === z;
    this.write(slot, wx, wy, relative ? base : z, code);
    this.write(slot + plane, rgb[0]!, rgb[1]!, rgb[2]!, phase);
    this.write(slot + 2 * plane, relative ? lift : 0, emphasis, opacity, scale);
  }

  flush(gl: WebGL2RenderingContext) {
    for (let row = 0; row < this.dirty.length;) {
      if (!this.dirty[row]) {
        row++;
        continue;
      }
      const start = row;
      while (this.dirty[row]) this.dirty[row++] = 0;
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, start, this.width, row - start,
        gl.RGBA, gl.FLOAT, this.data, start * this.width * 4);
    }
  }
}
