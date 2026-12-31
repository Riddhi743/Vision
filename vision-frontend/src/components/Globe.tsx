import { useEffect, useRef } from "react";
import type { MutableRefObject } from "react";

/*
 * Holo: the hologram in the middle of the home screen.
 *
 * Core   a turning ball of energy built from very fine marks: bands of short dashes
 *        like lines of data wrapped round a sphere, hair-thin circuit arcs, and dust.
 *        One side is gold and the other blue-white, with a second, smaller shell
 *        turning the other way inside it and a point of white heat at the centre.
 *
 *        It is round, but not perfectly: the surface swells and dips by a few percent
 *        and the swells drift slowly, so it looks alive and not drawn with a compass.
 *        Sound does not change that shape. What shows that it is listening is around
 *        it: a hair-thin ring that trembles with the voice, and faint rings that are
 *        drawn in towards the ball while it listens and pushed out while it speaks.
 *        Loudness only makes it glow a little brighter and crackle a little more.
 *
 * `level` (0..1 loudness) and `spectrum` (frequency data) are refs read every frame,
 * so sound drives it without re-rendering React.
 */

/** What VISION is doing: it decides how the globe moves. */
export type Phase = "idle" | "listening" | "working" | "speaking";

interface HoloProps {
  level: MutableRefObject<number>;
  spectrum: MutableRefObject<Uint8Array | null>;
  phase: Phase;
}

const PHASE_WORD: Record<Phase, string> = {
  idle: "STANDBY",
  listening: "LISTENING",
  working: "ACTIVATED",
  speaking: "SPEAKING",
};

/* A repeatable random number from a seed, so the globe looks the same on every load. */
const rand = (n: number) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};

interface P3 {
  x: number;
  y: number;
  z: number;
}
const onBall = (lat: number, lon: number, r: number): P3 => ({
  x: Math.cos(lat) * Math.cos(lon) * r,
  y: Math.sin(lat) * r,
  z: Math.cos(lat) * Math.sin(lon) * r,
});

/* Dust: points spread evenly over the ball, some pulled inwards to give it body. */
const SPARKS = 1000;
const POINTS = Array.from({ length: SPARKS }, (_, i) => {
  const y = 1 - (i / (SPARKS - 1)) * 2;
  const ring = Math.sqrt(1 - y * y);
  const turn = i * 2.39996323;
  const depth = rand(i) < 0.4 ? 0.25 + rand(i + 9) * 0.7 : 1;
  return { x: Math.cos(turn) * ring * depth, y: y * depth, z: Math.sin(turn) * ring * depth, bright: 0.35 + rand(i + 3) * 0.65 };
});

/* Data marks: short dashes lying along 64 bands of latitude, like rows of writing. A few
   stand upright, a quarter form a smaller shell inside, and a few float just off the surface. */
const BANDS = 64;
const DASHES = Array.from({ length: 4800 }, (_, i) => {
  const band = Math.floor(rand(i * 2 + 1) * BANDS);
  // even spacing by height keeps the poles from crowding
  const lat = Math.asin(((band + 0.5) / BANDS) * 2 - 1);
  const lon = rand(i * 2 + 2) * Math.PI * 2;
  const pick = rand(i + 700);
  const inner = pick >= 0.66 && pick < 0.92;
  const r = pick < 0.66 ? 1 : inner ? 0.62 : 1.04 + rand(i + 900) * 0.22;
  const upright = rand(i + 600) < 0.22;
  const long = (0.012 + rand(i + 500) ** 2 * 0.11) / Math.max(0.35, Math.cos(lat));
  const a = onBall(lat, lon, r);
  const b = upright ? onBall(lat + 0.02 + rand(i + 400) * 0.035, lon, r) : onBall(lat, lon + long, r);
  return { a, b, inner, weight: 0.45 + rand(i + 300) * 0.55 };
});

/* Circuit arcs: hair-thin runs along great circles of the outer and inner shells. */
const TRACES = Array.from({ length: 80 }, (_, i) => {
  const tiltA = rand(i * 3 + 1) * Math.PI;
  const tiltB = rand(i * 3 + 2) * Math.PI * 2;
  const start = rand(i * 3 + 3) * Math.PI * 2;
  const span = 0.3 + rand(i * 5 + 4) * 1.3;
  const radius = rand(i * 7 + 5) < 0.7 ? 1 : 0.62;
  const points: P3[] = [];
  for (let s = 0; s <= 16; s++) {
    const a = start + (span * s) / 16;
    let x = Math.cos(a) * radius;
    let y = Math.sin(a) * radius;
    let z = 0;
    const y1 = y * Math.cos(tiltA) - z * Math.sin(tiltA);
    z = y * Math.sin(tiltA) + z * Math.cos(tiltA);
    y = y1;
    const x1 = x * Math.cos(tiltB) + z * Math.sin(tiltB);
    z = -x * Math.sin(tiltB) + z * Math.cos(tiltB);
    x = x1;
    points.push({ x, y, z });
  }
  return { points, inner: radius < 1, weight: 0.5 + rand(i + 50) * 0.5 };
});

/* Where the flares sit on the surface. */
const FLARES = [
  onBall(0.5, 0.4, 1),
  onBall(-0.35, 2.2, 1),
  onBall(0.1, 3.9, 0.98),
  onBall(-0.7, 5.1, 1),
  onBall(0.85, 1.6, 1),
];

/* Colours by depth, back to front: the gold side, the seam between, and the cold side. */
const FIRE = ["214,120,6", "240,150,14", "255,180,34", "255,214,104"];
const SEAM = ["196,160,150", "226,196,170", "250,228,196", "255,248,232"];
const COLD = ["24,84,255", "44,120,255", "90,166,255", "170,214,255"];
const TINTS = [FIRE, SEAM, COLD];
const ALPHAS = [0.26, 0.48, 0.78, 1];
const WIDTHS = [0.45, 0.55, 0.7, 0.9];

interface Bolt {
  points: number[]; // x, y pairs in ball radii from the centre
  life: number;
}
/* One lightning bolt: a jagged path from near the centre out past the surface, with a fork. */
const strike = (seed: () => number): Bolt => {
  const angle = seed() * Math.PI * 2;
  const reach = 0.95 + seed() * 0.75;
  const points: number[] = [];
  let px = (seed() - 0.5) * 0.2;
  let py = (seed() - 0.5) * 0.2;
  const steps = 22;
  const ex = Math.cos(angle) * reach;
  const ey = Math.sin(angle) * reach;
  const bend = (seed() - 0.5) * 0.9; // the whole bolt curves a little
  for (let s = 0; s <= steps; s++) {
    const k = s / steps;
    const sway = Math.sin(k * Math.PI) * bend;
    const jx = (seed() - 0.5) * 0.085 * (s && s < steps ? 1 : 0);
    const jy = (seed() - 0.5) * 0.085 * (s && s < steps ? 1 : 0);
    points.push(px + (ex - px) * k - Math.sin(angle) * sway + jx, py + (ey - py) * k + Math.cos(angle) * sway + jy);
  }
  px = points[22];
  py = points[23];
  // the fork leaves part-way along; NaN marks the pen lifting
  points.push(NaN, NaN, px, py);
  const fork = angle + (seed() < 0.5 ? -1 : 1) * (0.4 + seed() * 0.5);
  for (let s = 1; s <= 8; s++) {
    points.push(px + Math.cos(fork) * 0.06 * s + (seed() - 0.5) * 0.06, py + Math.sin(fork) * 0.06 * s + (seed() - 0.5) * 0.06);
  }
  return { points, life: 1 };
};

export function Core({ level, spectrum, phase }: HoloProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef<HTMLSpanElement>(null);
  const percentRef = useRef<HTMLElement>(null);
  const phaseRef = useRef(phase);
  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    let smooth = 0;
    let angle = 0.6;
    let pace = 1;
    let last = 0;
    let shown = "";
    let fixed = 0;
    // With motion turned off the bolts are drawn once from fixed numbers and never change.
    const seed = still ? () => rand(++fixed) : Math.random;
    const bolts: Bolt[] = Array.from({ length: 6 }, () => strike(seed));
    let nextBolt = 0;
    let hear = 0; // 0 at rest, 1 while listening or speaking
    let flow = 0; // where the travelling rings are in their cycle

    const draw = (ms: number) => {
      frame = requestAnimationFrame(draw);
      // At rest it only turns slowly, so every other frame is enough and the processor
      // does half the work. It draws every frame again while it listens, works or speaks.
      if (phaseRef.current === "idle" && level.current < 0.02 && last && ms - last < 30) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const width = Math.round(canvas.clientWidth * dpr);
      const height = Math.round(canvas.clientHeight * dpr);
      if (!width || !height) return;
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      const now = phaseRef.current;
      const dt = last ? Math.min(0.05, (ms - last) / 1000) : 0;
      last = ms;
      const t = ms / 1000;
      smooth += (level.current - smooth) * 0.18;
      pace += ((now === "working" ? 3.2 : now === "idle" ? 1 : 1.8) - pace) * 0.04;
      if (!still) angle += dt * 0.2 * pace;

      // The readouts beside the globe, a few times a second.
      const text = `${PHASE_WORD[now]}|${(smooth * 100).toFixed(1)}`;
      if (text !== shown && Math.floor(t * 5) !== Math.floor((t - dt) * 5)) {
        shown = text;
        if (stateRef.current) stateRef.current.textContent = PHASE_WORD[now];
        if (percentRef.current) percentRef.current.textContent = `${(smooth * 100).toFixed(1)}%`;
      }

      const cx = width / 2;
      const cy = height / 2;
      const R = Math.min(width, height) * 0.36 * (1 + smooth * 0.03);
      const sinA = Math.sin(angle);
      const cosA = Math.cos(angle);
      const tilt = 0.3;
      const sinT = Math.sin(tilt);
      const cosT = Math.cos(tilt);
      // Turn a point about the upright axis, tip it towards the viewer, and flatten it.
      const sinB = Math.sin(-angle * 0.7 + 1);
      const cosB = Math.cos(-angle * 0.7 + 1);
      // The inner shell turns the other way, which is what gives the ball its depth.
      const place = (p: P3, inner = false, k = 1) => {
        const s = inner ? sinB : sinA;
        const c = inner ? cosB : cosA;
        const x = (p.x * c + p.z * s) * k;
        const z0 = (-p.x * s + p.z * c) * k;
        const y = p.y * k * cosT - z0 * sinT;
        const z = p.y * k * sinT + z0 * cosT;
        const near = 1 / (1.9 - z * 0.55);
        return { x: cx + x * R * near * 1.9, y: cy + y * R * near * 1.9, z: Math.max(-1, Math.min(1, z)) };
      };
      // The uneven shape: how far out a spot on the surface sits. Big slow swells plus
      // smaller ripples, fixed to the ball so the lumps turn with it, and drifting in time.
      const drift = still ? 0 : t;
      const lump = (p: P3, inner: boolean) => {
        const o = inner ? 2.4 : 0;
        return (
          1 +
          0.05 * Math.sin(2.1 * p.x + 1.3 * p.y + drift * 0.35 + o) * Math.cos(1.7 * p.z - 1.1 * p.y + drift * 0.27) +
          0.03 * Math.sin(3.7 * p.y - 2.9 * p.z + drift * 0.5 + o) +
          0.018 * Math.sin(6.3 * p.x + 5.1 * p.z - drift * 0.8)
        );
      };
      // The same idea for the rings round it, so they are loose loops and not compass circles.
      const loop = (a: number) => 1 + 0.018 * Math.sin(3 * a + drift * 0.3) + 0.012 * Math.sin(5 * a - drift * 0.45 + 1) + 0.007 * Math.sin(9 * a + drift * 0.7);
      const bins = spectrum.current;
      const active = now === "listening" || now === "speaking";
      hear += ((active ? 1 : 0) - hear) * 0.06;
      // Which colour a spot on screen takes: 0 gold (right and up), 1 seam, 2 cold (left and down).
      const side = (x: number, y: number) => {
        const m = 0.5 - ((x - cx) / R) * 0.62 + ((y - cy) / R) * 0.3;
        return m > 0.74 ? 2 : m > 0.6 ? 1 : 0;
      };
      const depth = (z: number) => Math.max(0, Math.min(3, Math.floor(((z + 1) / 2) * 4)));
      const gain = 0.85 + smooth * 0.45 + hear * 0.1;

      ctx.clearRect(0, 0, width, height);
      ctx.globalCompositeOperation = "lighter";
      ctx.lineCap = "round";

      // The glow the ball sits in: gold on one side, cold light on the other, white heat inside.
      const glow = (gx: number, gy: number, radius: number, stops: [number, string][]) => {
        const g = ctx.createRadialGradient(gx, gy, 0, gx, gy, radius);
        for (const [at, colour] of stops) g.addColorStop(at, colour);
        ctx.fillStyle = g;
        ctx.fillRect(gx - radius, gy - radius, radius * 2, radius * 2);
      };
      glow(cx + R * 0.28, cy - R * 0.08, R * 1.25, [
        [0, `rgba(255,170,30,${0.42 + smooth * 0.3})`],
        [0.55, "rgba(255,140,10,0.16)"],
        [1, "rgba(255,140,10,0)"],
      ]);
      glow(cx - R * 0.42, cy + R * 0.22, R * 1.15, [
        [0, `rgba(40,120,255,${0.5 + smooth * 0.2})`],
        [0.55, "rgba(30,90,255,0.18)"],
        [1, "rgba(30,90,255,0)"],
      ]);

      glow(cx, cy, R * 0.42, [
        [0, `rgba(240,246,255,${0.5 + smooth * 0.3})`],
        [0.3, "rgba(255,210,140,0.2)"],
        [1, "rgba(120,160,255,0)"],
      ]);

      // Listening: a hair-thin ring round the ball that trembles with the voice, drawn twice,
      // and faint rings travelling inwards while it listens, outwards while it speaks.
      if (!still) flow = (flow + dt * (now === "speaking" ? 0.5 : -0.5)) % 1;
      if (hear > 0.02) {
        for (let k = 0; k < 3; k++) {
          const at = (((flow + k / 3) % 1) + 1) % 1; // 0 at the ball, 1 far out
          const fade = Math.sin(at * Math.PI) * hear * (0.22 + smooth * 0.5);
          ctx.strokeStyle = `rgba(${now === "speaking" ? "255,206,120" : "130,205,255"},${fade})`;
          ctx.lineWidth = dpr * 0.7;
          ctx.beginPath();
          for (let q = 0; q <= 90; q++) {
            const a = (q / 90) * Math.PI * 2;
            const r = R * (1.2 + at * 0.4) * loop(a + k);
            if (q === 0) ctx.moveTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
            else ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
          }
          ctx.stroke();
        }
      }
      for (let pass = 0; pass < 2; pass++) {
        ctx.strokeStyle = pass
          ? `rgba(255,206,120,${0.12 + hear * 0.3})`
          : `rgba(150,215,255,${0.28 + hear * 0.55})`;
        ctx.lineWidth = dpr * (pass ? 0.5 : 0.7);
        ctx.beginPath();
        const steps = 180;
        for (let k = 0; k <= steps; k++) {
          const a = (k / steps) * Math.PI * 2;
          // the same wave on both halves, so the ring closes without a jump
          const half = Math.abs(((k / steps) * 2) % 2 - 1);
          const loud = bins && bins.length ? bins[Math.floor(half * bins.length * 0.5)] / 255 : 0;
          const tremble = (loud * 0.05 + smooth * 0.03 * Math.sin(a * 24 + t * 9)) * hear;
          const idle = still ? 0 : Math.sin(a * 6 + t * 1.2) * 0.004;
          const r = R * (1.2 + (pass ? -1 : 1) * tremble + idle) * loop(a);
          const x = cx + Math.cos(a - Math.PI / 2) * r;
          const y = cy + Math.sin(a - Math.PI / 2) * r;
          if (k === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      // Data marks, gathered by colour and depth so each group is drawn in one stroke.
      const groups: Path2D[] = Array.from({ length: 12 }, () => new Path2D());
      for (let i = 0; i < DASHES.length; i++) {
        const dash = DASHES[i];
        // a slow shimmer: each mark dims and returns on its own beat
        if (!still && Math.sin(t * (0.6 + dash.weight) + i) < -0.86) continue;
        const k = lump(dash.a, dash.inner);
        const a = place(dash.a, dash.inner, k);
        const b = place(dash.b, dash.inner, k);
        const group = groups[side(a.x, a.y) * 4 + depth(a.z)];
        group.moveTo(a.x, a.y);
        group.lineTo(b.x, b.y);
      }
      for (let tint = 0; tint < 3; tint++) {
        for (let d = 0; d < 4; d++) {
          ctx.strokeStyle = `rgba(${TINTS[tint][d]},${Math.min(1, ALPHAS[d] * gain)})`;
          ctx.lineWidth = dpr * WIDTHS[d];
          ctx.stroke(groups[tint * 4 + d]);
        }
      }

      // Circuit arcs.
      for (let i = 0; i < TRACES.length; i++) {
        const trace = TRACES[i];
        const live = bins && bins.length ? bins[(i * 5) % bins.length] / 255 : 0;
        const first = place(trace.points[0], trace.inner, lump(trace.points[0], trace.inner));
        const d = depth(first.z);
        const alpha = ALPHAS[d] * trace.weight * (0.6 + live * 0.5 * hear + smooth * 0.3);
        ctx.strokeStyle = `rgba(${TINTS[side(first.x, first.y)][d]},${Math.min(1, alpha)})`;
        ctx.lineWidth = dpr * (0.3 + d * 0.14);
        ctx.beginPath();
        ctx.moveTo(first.x, first.y);
        let end = first;
        for (let s = 1; s < trace.points.length; s++) {
          end = place(trace.points[s], trace.inner, lump(trace.points[s], trace.inner));
          ctx.lineTo(end.x, end.y);
        }
        ctx.stroke();
        ctx.fillStyle = `rgba(255,244,230,${Math.min(1, alpha * 1.3)})`;
        ctx.fillRect(end.x - dpr * 0.7, end.y - dpr * 0.7, dpr * 1.4, dpr * 1.4);
      }

      // Dust.
      for (let i = 0; i < POINTS.length; i++) {
        const point = POINTS[i];
        const p = place(point, false, lump(point, false));
        const d = depth(p.z);
        const flicker = still ? 1 : 0.65 + 0.35 * Math.sin(t * 3 + i);
        const size = dpr * (0.45 + d * 0.22);
        ctx.fillStyle = `rgba(${TINTS[side(p.x, p.y)][d]},${Math.min(1, ALPHAS[d] * point.bright * flicker * gain)})`;
        ctx.fillRect(p.x - size / 2, p.y - size / 2, size, size);
      }

      // Hair-thin rays from the centre.
      for (let k = 0; k < 34; k++) {
        const a = rand(k + 70) * Math.PI * 2 + (still ? 0 : t * 0.04);
        const reach = R * (0.55 + rand(k + 80) * 0.7) * (1 + smooth * 0.3);
        const ex = cx + Math.cos(a) * reach;
        const ey = cy + Math.sin(a) * reach;
        const ray = ctx.createLinearGradient(cx, cy, ex, ey);
        const tint = TINTS[side(ex, ey)];
        ray.addColorStop(0, "rgba(255,255,255,0.5)");
        ray.addColorStop(0.35, `rgba(${tint[3]},0.28)`);
        ray.addColorStop(1, `rgba(${tint[1]},0)`);
        ctx.strokeStyle = ray;
        ctx.lineWidth = dpr * (0.3 + rand(k + 90) * 0.5);
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(ex, ey);
        ctx.stroke();
      }

      // Lightning: bolts fade quickly and a fresh one strikes every moment or so.
      if (!still) {
        nextBolt -= dt;
        if (nextBolt <= 0) {
          bolts[Math.floor(Math.random() * bolts.length)] = strike(seed);
          // a bolt now and then; a little more often with sound, and most while working
          nextBolt = (0.1 + Math.random() * 0.5) / (0.5 + smooth * 2 + (now === "working" ? 1.6 : now === "idle" ? 0 : 0.4));
        }
      }
      ctx.lineJoin = "round";
      const boltReach = 0.9;
      const boltWide = 0.6 + smooth * 0.3;
      for (const bolt of bolts) {
        if (!still) bolt.life = Math.max(0, bolt.life - dt * 2.4);
        const life = still ? 0.7 : bolt.life;
        if (life <= 0.02) continue;
        ctx.beginPath();
        let pen = false;
        for (let k = 0; k < bolt.points.length; k += 2) {
          const bx = bolt.points[k];
          if (Number.isNaN(bx)) {
            pen = false;
            continue;
          }
          const x = cx + bx * R * boltReach;
          const y = cy + bolt.points[k + 1] * R * boltReach;
          if (pen) ctx.lineTo(x, y);
          else ctx.moveTo(x, y);
          pen = true;
        }
        ctx.strokeStyle = `rgba(70,150,255,${(0.2 + smooth * 0.2) * life})`;
        ctx.lineWidth = dpr * 2.6 * boltWide;
        ctx.stroke();
        ctx.strokeStyle = `rgba(200,232,255,${0.9 * life})`;
        ctx.lineWidth = dpr * boltWide;
        ctx.stroke();
      }

      // Flares: a small star with a long thin streak, on the near side only.
      const flare = (x: number, y: number, size: number, power: number) => {
        glow(x, y, size * 0.5, [
          [0, `rgba(255,255,255,${0.9 * power})`],
          [0.25, `rgba(170,210,255,${0.4 * power})`],
          [1, "rgba(120,170,255,0)"],
        ]);
        for (const [dx, dy, long] of [
          [1, 0, 1.5],
          [0, 1, 0.55],
        ]) {
          const streak = ctx.createLinearGradient(x - dx * size * long, y - dy * size * long, x + dx * size * long, y + dy * size * long);
          streak.addColorStop(0, "rgba(150,200,255,0)");
          streak.addColorStop(0.5, `rgba(255,255,255,${0.85 * power})`);
          streak.addColorStop(1, "rgba(150,200,255,0)");
          ctx.strokeStyle = streak;
          ctx.lineWidth = dpr * 0.8;
          ctx.beginPath();
          ctx.moveTo(x - dx * size * long, y - dy * size * long);
          ctx.lineTo(x + dx * size * long, y + dy * size * long);
          ctx.stroke();
        }
      };
      for (let i = 0; i < FLARES.length; i++) {
        const p = place(FLARES[i], false, lump(FLARES[i], false));
        if (p.z < 0.1) continue;
        const twinkle = still ? 1 : 0.6 + 0.4 * Math.sin(t * 2.3 + i * 1.9);
        flare(p.x, p.y, R * 0.2, Math.min(1, p.z * 1.3 * twinkle * (0.8 + smooth)));
      }
      flare(cx, cy, R * 0.3, Math.min(1, 0.7 + smooth * 0.4));

      ctx.globalCompositeOperation = "source-over";
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [level, spectrum]);

  return (
    <>
      <canvas ref={canvasRef} className="deck-core-canvas" aria-hidden="true" />
      <p className="deck-tag is-left" aria-hidden="true">
        <span ref={stateRef}>STANDBY</span>
      </p>
      <p className="deck-tag is-right" aria-hidden="true">
        <strong ref={percentRef}>0.0%</strong>
        <span>Voice level</span>
      </p>
    </>
  );
}

