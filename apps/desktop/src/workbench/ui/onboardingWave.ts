// Dot positions and radii are in CSS pixels.
const HERO = { width: 117, height: 48, columns: 20, rows: 4, start: 6.5, span: 102, pitch: 4.18 };
const RAIL = { width: 210, height: 26, columns: 44 };
const SCALE = 4; // Supersample the subpixel dots even on low-density displays.
const TAU = 2 * Math.PI;
const ENTRY_SECONDS = 1.34;
const MINT = { main: "#9de3d6", shadow: "#aac9db", crest: "#d9fdf1", flash: "#fcfffe" };
const GRAY = { main: "#b8b6b1", shadow: "#aba9b1", crest: "#d1cec7", flash: "#dbdad3" };

function smoothStep(value: number, start: number, end: number) {
  const t = Math.max(0, Math.min(1, (value - start) / (end - start)));
  return t * t * (3 - 2 * t);
}

function bell(distance: number, width: number) {
  return Math.exp(-(distance * distance) / (width * width));
}

function drawOnboardingWave(ctx: CanvasRenderingContext2D, linked: boolean, seconds: number) {
  const grid = HERO;
  const palette = linked ? MINT : GRAY;
  const entry = seconds / ENTRY_SECONDS;
  ctx.clearRect(0, 0, grid.width, grid.height);

  for (let column = 0; column <= grid.columns; column++) {
    const u = column / grid.columns;
    const fromCenter = Math.abs(2 * u - 1);
    // An unconfirmed connection has a gap, including during the entrance.
    const opacity = linked ? 1 : 0.68 * smoothStep(fromCenter, 0.13, 0.28);
    if (!opacity) continue;

    const phase = TAU * u;
    const arch = Math.sin(Math.PI * u);
    const crest =
      1.62 * Math.sin(phase - 0.74 * seconds + 0.52) * (0.52 + 0.48 * arch) +
      0.21 * Math.sin(2 * phase + 0.55 * seconds);
    const width = 1.03 + 0.76 * arch + 0.16 * Math.sin(0.89 * seconds + phase);
    const shine = (0.5 + 0.5 * Math.cos(phase - 1.13 * seconds - 1.2)) ** 8;

    for (let row = -grid.rows; row <= grid.rows; row++) {
      const strength = bell(row - crest, width);
      const light = shine * strength;
      let y = grid.pitch * row + arch * 0.84 * Math.sin(phase - 0.85 * seconds + 0.35 * row);
      let radius = 0.44 + 0.65 * strength + 0.2 * light;
      let alpha = 0.09 + 0.65 * strength + 0.22 * light;
      let color = light > 0.45 ? palette.crest : row > crest + 0.5 ? palette.shadow : palette.main;

      if (entry < 1) {
        // Sweep once from left to right, or from both ends toward the gap.
        const time = entry - 0.55 * (linked ? u : 1 - fromCenter) - 0.009 * Math.abs(row);
        const reveal = smoothStep(time, -0.025, 0.24);
        const flash = bell(time - 0.18, 0.093);
        alpha = alpha * (0.09 + 0.91 * reveal) + flash * (0.21 + 0.21 * alpha);
        radius *= 0.53 + 0.47 * reveal + 0.27 * flash;
        y = y * (0.42 + 0.58 * reveal + 0.18 * flash) - 1.9 * flash;
        if (flash > 0.61 && alpha > 0.56) color = palette.flash;
      }
      ctx.fillStyle = color;
      ctx.globalAlpha = Math.min(1, alpha * opacity);
      ctx.beginPath();
      ctx.arc(grid.start + grid.span * u, grid.height / 2 + y, radius, 0, TAU);
      ctx.fill();
    }
  }
}

// A fine, receding ripple crosses a wider ribbon. Fixed column weights vary
// the size of the dots without adding random noise between frames.
const railColumns = Array.from({ length: RAIL.columns + 1 }, (_, i) => ({
  x: 4 + (RAIL.width - 8) * i / RAIL.columns,
  phase: TAU * 1.8 * i / RAIL.columns,
  weight: 0.5 + 0.5 * Math.sin(i * 13.7 + 2 * Math.cos(i * 5.1)),
}));

function pearl(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, alpha: number) {
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
}

function drawEffortWave(ctx: CanvasRenderingContext2D, seconds: number, foreground: string, background: string) {
  ctx.clearRect(0, 0, RAIL.width, RAIL.height);
  const mid = RAIL.height / 2;
  for (const { x, phase, weight } of railColumns) {
    const back = phase * 0.83 + 0.72 * seconds;
    const echo = mid + 5.9 * Math.sin(back);
    ctx.fillStyle = background;
    pearl(ctx, x + 2, echo, 0.68 + 0.3 * weight, 0.42 + 0.18 * Math.cos(back));
    pearl(ctx, x + 1, echo + 3.4, 0.55, 0.28);

    const angle = phase - 1.07 * seconds;
    const crest = mid + 4.5 * Math.sin(angle) + 1.2 * Math.sin(1.7 * angle + 0.5 * seconds);
    const tilt = Math.cos(angle);
    const pitch = 3.5 + 0.7 * tilt;
    const shine = (0.5 + 0.5 * Math.cos(1.9 * phase - 2.6 * seconds)) ** 5;
    ctx.fillStyle = foreground;
    for (let row = -2; row <= 2; row++) {
      const depth = Math.abs(row);
      const y = crest + pitch * row;
      const intensity = (1 - 0.36 * depth) * (0.52 + 0.48 * weight);
      const radius = 0.39 + intensity * (0.92 + 0.56 * shine);
      const alpha = Math.min(1, intensity * (0.94 + 0.5 * shine)) * smoothStep(Math.min(y, RAIL.height - y), 0, 3);
      const px = x + row * tilt + (weight - 0.5) * depth;
      if (row === 0 && shine > 0.03) pearl(ctx, px, y, 2.3 * radius, 0.16 * alpha * shine);
      pearl(ctx, px, y, radius, alpha);
    }
  }
}

export function startOnboardingWave(canvas: HTMLCanvasElement, linked: boolean) {
  return startWave(canvas, HERO, 0, (ctx, seconds) => drawOnboardingWave(ctx, linked, seconds))?.stop;
}

export function startEffortWave(canvas: HTMLCanvasElement, offset: number) {
  const fill = canvas.closest(".ap-effort-fill");
  if (!fill) return;
  // These computed styles stay live through CSS color transitions, including
  // reversals. Sample each layer once per frame without restarting the wave.
  const foreground = getComputedStyle(canvas);
  const background = getComputedStyle(fill);
  return startWave(canvas, RAIL, ENTRY_SECONDS + offset, (ctx, seconds) => {
    drawEffortWave(ctx, seconds, foreground.color, background.color);
  }, false);
}

function startWave(
  canvas: HTMLCanvasElement, grid: { width: number; height: number }, initial: number,
  draw: (ctx: CanvasRenderingContext2D, seconds: number) => void,
  active = true,
) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  canvas.width = grid.width * SCALE;
  canvas.height = grid.height * SCALE;
  ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  let frame = 0;
  let seconds = initial;
  let previous = 0;

  const tick = (now: number) => {
    if (now - previous >= 30) {
      seconds += (now - previous) / 1000;
      previous = now;
      draw(ctx, seconds);
    }
    frame = requestAnimationFrame(tick);
  };

  const syncPlayback = () => {
    cancelAnimationFrame(frame);
    if (!active || document.hidden) return;
    if (reduced.matches) seconds = Math.max(seconds, ENTRY_SECONDS);
    draw(ctx, seconds);
    previous = performance.now();
    if (!reduced.matches) frame = requestAnimationFrame(tick);
  };

  syncPlayback();
  reduced.addEventListener("change", syncPlayback);
  document.addEventListener("visibilitychange", syncPlayback);
  return {
    setActive(next: boolean) {
      if (next === active) return;
      active = next;
      syncPlayback();
    },
    redrawStill() {
      if (active && reduced.matches && !document.hidden) draw(ctx, seconds);
    },
    stop() {
      cancelAnimationFrame(frame);
      reduced.removeEventListener("change", syncPlayback);
      document.removeEventListener("visibilitychange", syncPlayback);
    },
  };
}
