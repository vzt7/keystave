// A WebGL timer result can arrive several callbacks after its CPU sample.
// Keep its original frame-ring slot, never waiting on an unavailable result.
interface TimerExtension {
  TIME_ELAPSED_EXT: number;
  GPU_DISJOINT_EXT: number;
}

interface FrameQuery {
  query: WebGLQuery;
  slot: number;
}

const MAX_PENDING = 8;

export class GpuFrameTimer {
  private gl: WebGL2RenderingContext | null = null;
  private ext: TimerExtension | null = null;
  private active: FrameQuery | null = null;
  private pending: FrameQuery[] = [];
  readonly samples: Float64Array;
  dropped = 0;
  disjointCount = 0;

  constructor(capacity: number) {
    this.samples = new Float64Array(capacity).fill(NaN);
  }

  get pendingCount(): number {
    return this.pending.length;
  }

  get supported(): boolean | null {
    return this.gl ? this.ext !== null : null;
  }

  private discardPending(): void {
    this.dropped += this.pending.length;
    if (this.gl && !this.gl.isContextLost()) {
      for (const item of this.pending) this.gl.deleteQuery(item.query);
    }
    this.pending.length = 0;
  }

  // The same JS context object can be restored with entirely new GL objects.
  detach(): void {
    this.end(false);
    this.discardPending();
    this.gl = null;
    this.ext = null;
  }

  reset(): void {
    this.detach();
    this.dropped = 0;
    this.disjointCount = 0;
    this.samples.fill(NaN);
  }

  poll(): void {
    const { gl, ext, pending } = this;
    if (!gl || !ext) return;
    if (gl.isContextLost()) {
      this.detach();
      return;
    }
    let ready = 0;
    while (ready < pending.length &&
           gl.getQueryParameter(pending[ready].query, gl.QUERY_RESULT_AVAILABLE)) {
      ready++;
    }
    // The disjoint flag applies to all outstanding results, even ready ones.
    if (gl.getParameter(ext.GPU_DISJOINT_EXT)) {
      this.disjointCount++;
      this.discardPending();
      return;
    }
    for (let i = 0; i < ready; i++) {
      const { query, slot } = pending[i];
      const ns = gl.getQueryParameter(query, gl.QUERY_RESULT);
      if (Number.isFinite(ns) && ns >= 0) this.samples[slot] = ns / 1e6;
      else this.dropped++;
      gl.deleteQuery(query);
    }
    if (ready) pending.splice(0, ready);
  }

  begin(gl: WebGL2RenderingContext | null, slot: number): void {
    if (this.gl !== gl) {
      this.detach();
      if (gl && !gl.isContextLost()) {
        this.gl = gl;
        this.ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");
      }
    }
    this.poll();
    if (!gl || !this.ext) return;
    // A stalled driver must never write into a slot that has wrapped.
    if (this.pending[0]?.slot === slot) {
      gl.deleteQuery(this.pending.shift()!.query);
      this.dropped++;
    }
    const target = this.ext.TIME_ELAPSED_EXT;
    if (this.pending.length >= MAX_PENDING || gl.getQuery(target, gl.CURRENT_QUERY)) {
      this.dropped++;
      return;
    }
    const query = gl.createQuery();
    if (!query) {
      this.dropped++;
      return;
    }
    gl.beginQuery(target, query);
    this.active = { query, slot };
  }

  end(complete: boolean): void {
    const { active, gl, ext } = this;
    if (!active || !gl || !ext) return;
    this.active = null;
    if (gl.isContextLost()) {
      this.dropped++;
      return;
    }
    gl.endQuery(ext.TIME_ELAPSED_EXT);
    if (complete) this.pending.push(active);
    else {
      gl.deleteQuery(active.query);
      this.dropped++;
    }
  }
}
