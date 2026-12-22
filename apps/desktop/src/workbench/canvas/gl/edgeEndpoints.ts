// Stable mapped-node slots. The wire pass also needs endpoints outside
// the visible sculpture list, and the exact (pre-rounded) crown height.
export interface WireEndpoint {
  wx: number;
  wy: number;
  wz: number;
  scale3d: number;
  crownTopZ: number;
  spotMix: number;
}

const WIDTH = 1024;

export class WireEndpointTexture {
  private tex: WebGLTexture | null = null;
  private data = new Float32Array(0);

  bind(gl: WebGL2RenderingContext, nodes: readonly (WireEndpoint | undefined)[], reuse: boolean) {
    const rows = Math.ceil(nodes.length / WIDTH);
    if (!rows || rows > 2048) return false;
    const tex = this.tex ??= gl.createTexture();
    if (!tex) return false;
    gl.activeTexture(gl.TEXTURE6);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.activeTexture(gl.TEXTURE0);
    if (reuse && this.data.length >= rows * WIDTH * 4) return true;

    gl.activeTexture(gl.TEXTURE6);
    const resize = this.data.length < rows * WIDTH * 4;
    if (resize) {
      this.data = new Float32Array(rows * WIDTH * 4);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    }
    const data = this.data;
    let start = rows;
    let end = 0;
    for (let i = 0; i < nodes.length; ++i) {
      const n = nodes[i];
      if (!n) continue;
      const offset = i * 4;
      const z = Math.fround(n.wz + n.crownTopZ * n.scale3d);
      if (data[offset] === Math.fround(n.wx) && data[offset + 1] === Math.fround(n.wy) &&
          data[offset + 2] === z && data[offset + 3] === Math.fround(n.spotMix)) continue;
      data[offset] = n.wx;
      data[offset + 1] = n.wy;
      data[offset + 2] = z;
      data[offset + 3] = n.spotMix;
      const row = Math.floor(i / WIDTH);
      start = Math.min(start, row);
      end = row + 1;
    }
    if (resize) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, WIDTH, rows, 0, gl.RGBA, gl.FLOAT, data);
    } else if (end > start) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, start, WIDTH, end - start,
        gl.RGBA, gl.FLOAT, data, start * WIDTH * 4);
    }
    gl.activeTexture(gl.TEXTURE0);
    return true;
  }
}
