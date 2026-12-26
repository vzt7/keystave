import { useLayoutEffect, useRef } from "react";

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (t: number) => Math.max(0, Math.min(1, t));

function smooth(t: number) {
  const u = clamp(t);
  return u * u * (3 - 2 * u);
}

// Scatter a jittered grid once per selection, so individual dots follow smooth paths.
function scatter(x: number, y: number, direction: number) {
  const dots = [];
  const jitter = () => 2 * Math.random() - 1;
  for (let row = -7; row <= 7; row++) {
    for (let col = -3; col <= 3; col++) {
      if ((row / 7.9) ** 2 + (col / 3.85) ** 2 > 1.14) continue;
      const along = (row + jitter() * 0.32) / 7.7;
      const across = (col + jitter() * 0.27) / 3.35;
      const strength = clamp(1 - 0.5 * along ** 2 - 0.6 * across ** 2);
      const phase = Math.random() * Math.PI * 2;
      const drift = jitter();
      const hue = Math.random();
      dots.push({
        x: x + across * 2.6,
        y: y + direction * along * 2.6,
        vx: 0,
        vy: 0,
        alpha: 0,
        size: 0,
        along,
        across,
        phase,
        drift,
        offset: jitter(),
        radius: 0.36 + strength * 0.48 + Math.random() * 0.53 + 0.18 * along,
        opacity: 0.23 + strength * 0.5 + Math.random() * 0.23 + 0.13 * along,
        highlight: hue > 0.9 ? "#ffeac4" : hue > 0.61 ? "#ffdb92" : null,
      });
    }
  }
  return dots;
}

type Flight = { dots: ReturnType<typeof scatter>; cores: number[] };

/** The DOM owns the selected radio at rest. Only paint the narrow strip during a change. */
export function useOnboardingTrackMotion(visible: boolean, selected: number) {
  const ref = useRef<HTMLCanvasElement>(null);
  const previous = useRef<number | null>(null);
  const flight = useRef<Flight | null>(null);

  useLayoutEffect(() => {
    const old = previous.current;
    previous.current = visible ? selected : null;
    const continuing = flight.current;
    flight.current = null;
    const canvas = ref.current;
    const list = canvas?.parentElement;
    if (!visible || old === null || old === selected || !canvas || !list || document.hidden) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const box = canvas.getBoundingClientRect();
    if (reduced.matches || !box.width || !box.height) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const centers = Array.from(list.querySelectorAll(".ks-onb-track-radio"), (radio) => {
      const rect = radio.getBoundingClientRect();
      return { x: rect.left - box.left + rect.width / 2, y: rect.top - box.top + rect.height / 2 };
    });
    const from = centers[old];
    const to = centers[selected];
    if (!from || !to) return;
    // On a reversal the cloud can still be far from the previously selected row.
    const startY = continuing
      ? continuing.dots.reduce((sum, dot) => sum + dot.y, 0) / continuing.dots.length
      : from.y;
    const distance = Math.abs(to.y - startY);
    const direction = Math.sign(to.y - startY);
    const duration = 425 + Math.min(235, distance * 1.18);
    const rowHeight = Math.abs(centers[1].y - centers[0].y);
    const arc = 3 + 9 * smooth((distance - rowHeight) / Math.max(rowHeight, 1));
    const accent = getComputedStyle(canvas).color;
    const scale = Math.max(2, Math.min(3, window.devicePixelRatio));
    const width = Math.round(box.width * scale);
    const height = Math.round(box.height * scale);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    ctx.setTransform(canvas.width / box.width, 0, 0, canvas.height / box.height, 0, 0);

    // A rapid change starts at the previous frame, including each dot's velocity.
    const dots = continuing?.dots ?? scatter(from.x, from.y, direction);
    const origins = dots.map(({ x, y, vx, vy, alpha, size, along, drift, offset }) => {
      // Reorder by the current position on a turn so the former tail can lead.
      const lead = continuing ? Math.tanh(direction * (y - startY) / 20 + 0.25 * along) : along;
      const lag = clamp(0.5 - 0.48 * lead + 0.1 * drift);
      const delay = continuing ? 0 : 0.16 * lag ** 1.5;
      const end = 0.75 + 0.24 * lag + 0.01 * offset;
      return { x, y, vx, vy, alpha, size, lead, delay, end };
    });
    const initial = continuing?.cores ?? centers.map((_, i) => Number(i === old));
    const cores = [...initial];
    let frame = 0;
    let last = performance.now();
    let elapsed = 0;
    let dt = 0;
    const stop = () => {
      cancelAnimationFrame(frame);
      list.removeAttribute("data-moving");
      reduced.removeEventListener("change", finish);
      document.removeEventListener("visibilitychange", finish);
      resize.disconnect();
    };
    const finish = () => {
      flight.current = null;
      stop();
    };
    const initialHeight = canvas.clientHeight;
    const resize = new ResizeObserver(() => {
      if (canvas.clientHeight !== initialHeight) finish();
    });
    const circle = (x: number, y: number, radius: number, alpha: number, color = accent) => {
      if (alpha < 0.006) return;
      ctx.fillStyle = color;
      ctx.globalAlpha = Math.min(1, alpha);
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, 2 * Math.PI);
      ctx.fill();
    };
    const draw = (now: number) => {
      // Smooth irregular frame intervals and cap stalls to avoid large jumps.
      if (now > last) {
        const gap = Math.min(40, now - last);
        dt = dt ? mix(dt, gap, 0.4) : Math.min(gap, 1000 / 60);
        elapsed += dt;
      }
      const t = clamp(elapsed / duration);
      if (t === 1) return finish();
      const carry = elapsed * Math.exp(-7 * t) * (1 - t);
      const blend = continuing ? smooth(t / 0.23) : 1;
      ctx.clearRect(0, 0, box.width, box.height);
      const release = 1 - smooth(t / 0.21);
      const settle = smooth((t - 0.64) / 0.28) + 0.05 * Math.sin(Math.PI * clamp((t - 0.8) / 0.2)) ** 2;
      centers.forEach(({ x, y }, i) => {
        const size = initial[i] * release + (i === selected ? settle : 0);
        cores[i] = size;
        circle(x, y, 7 * size, 0.074 * size);
        circle(x, y, 3.75 * size, 1.3 * size);
      });
      dots.forEach((dot, i) => {
        const a = origins[i];
        const u = clamp((t - a.delay) / (a.end - a.delay));
        // The bend and the lead both taper to zero with zero slope at each end.
        const spread = (4 * u * (1 - u)) ** 2;
        const progress = smooth(u) + spread * (0.07 + 0.06 * a.lead + 0.08 * (1 - 2 * u));
        const turn = Math.PI * progress;
        const cos = Math.cos(turn);
        const curl = dot.across * cos + dot.drift * Math.sin(turn);
        const side = arc + direction * 6 * cos + (10.5 - 2.5 * a.lead) * curl;
        const lift = 2.2 * dot.offset + 1.6 * Math.sin(dot.phase + 2 * turn);
        const x = mix(a.x, to.x, progress) + spread * side + a.vx * carry;
        const y = mix(a.y, to.y, progress) + direction * spread * lift + a.vy * carry;
        const fade = smooth(u / 0.16) * smooth((1 - u) / 0.22);
        const light = dot.opacity * (0.89 + 0.11 * Math.sin(dot.phase + 7.1 * t));
        dot.alpha = mix(a.alpha, fade * light, blend);
        dot.size = mix(a.size, dot.radius * (0.76 + 0.29 * spread), blend);
        if (now > last) {
          dot.vx = mix(dot.vx, (x - dot.x) / dt, 0.77);
          dot.vy = mix(dot.vy, (y - dot.y) / dt, 0.77);
        }
        dot.x = x;
        dot.y = y;
        if (dot.highlight) {
          // Let the existing glow trail the sharp point by 5 ms, regardless of refresh rate.
          circle(x - 5 * dot.vx, y - 5 * dot.vy, dot.size * 2.7, dot.alpha * 0.12, dot.highlight);
        }
        circle(x, y, dot.size, dot.alpha, dot.highlight ?? accent);
      });
      // The last particles settle into a faint expanding ring.
      if (t > 0.686) {
        const u = (t - 0.686) / 0.314;
        ctx.globalAlpha = 0.41 * Math.sin(Math.PI * u) * (1 - u);
        ctx.strokeStyle = accent;
        ctx.beginPath();
        ctx.arc(to.x, to.y, 16 - 8 * (1 - u) ** 2, 0, Math.PI * 2);
        ctx.stroke();
      }
      last = Math.max(last, now);
      frame = requestAnimationFrame(draw);
    };

    flight.current = { dots, cores };
    list.setAttribute("data-moving", "");
    resize.observe(canvas);
    reduced.addEventListener("change", finish);
    document.addEventListener("visibilitychange", finish);
    draw(last);
    return stop;
  }, [visible, selected]);

  return ref;
}
