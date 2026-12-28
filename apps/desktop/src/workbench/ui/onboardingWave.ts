// A fixed dot grid with a moving band of light. Positions are in CSS pixels.
const HERO = { width: 117, height: 48, columns: 20, rows: 4, start: 6.5, span: 102, pitch: 4.18 };
const RAIL = { width: 210, height: 26, columns: 45, rows: 3, start: 4, span: 202, pitch: 3.55 };
const SCALE = 4; // Supersample the subpixel dots even on low-density displays.
const TAU = 2 * Math.PI;
const ENTRY_SECONDS = 1.34;
const MINT = { main: "#9de3d6", shadow: "#aac9db", crest: "#d9fdf1", flash: "#fcfffe" };
const GRAY = { main: "#b8b6b1", shadow: "#aba9b1", crest: "#d1cec7", flash: "#dbdad3" };
const PEARL = { main: "#fffefa", shadow: "#eeeaff", crest: "#fff", flash: "#fff" };

function smoothStep(value: number, start: number, end: number) {
  const t = Math.max(0, Math.min(1, (value - start) / (end - start)));
  return t * t * (3 - 2 * t);
}

function bell(distance: number, width: number) {
  return Math.exp(-(distance * distance) / (width * width));
}

function drawWave(ctx: CanvasRenderingContext2D, linked: boolean, seconds: number, grid: typeof HERO) {
  const palette = grid === RAIL ? PEARL : linked ? MINT : GRAY;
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

export function startOnboardingWave(canvas: HTMLCanvasElement, linked: boolean) {
  return startWave(canvas, linked, HERO, 0);
}

export function startEffortWave(canvas: HTMLCanvasElement, offset: number) {
  // The slider opens on a settled ripple, without replaying the welcome sweep.
  return startWave(canvas, true, RAIL, ENTRY_SECONDS + offset);
}

function startWave(canvas: HTMLCanvasElement, linked: boolean, grid: typeof HERO, initial: number) {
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
      drawWave(ctx, linked, seconds, grid);
    }
    frame = requestAnimationFrame(tick);
  };

  const syncPlayback = () => {
    cancelAnimationFrame(frame);
    if (document.hidden) return;
    if (reduced.matches) seconds = Math.max(seconds, ENTRY_SECONDS);
    drawWave(ctx, linked, seconds, grid);
    previous = performance.now();
    if (!reduced.matches) frame = requestAnimationFrame(tick);
  };

  syncPlayback();
  reduced.addEventListener("change", syncPlayback);
  document.addEventListener("visibilitychange", syncPlayback);
  return () => {
    cancelAnimationFrame(frame);
    reduced.removeEventListener("change", syncPlayback);
    document.removeEventListener("visibilitychange", syncPlayback);
  };
}
