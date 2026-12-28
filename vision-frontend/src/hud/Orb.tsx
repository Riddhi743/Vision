import { useEffect, useRef } from "react";
import type { MutableRefObject } from "react";

/*
 * Orb: the voice element in the middle of the console. Four layers, all drawn on one canvas:
 *
 *   shell     about 9,000 fine points on a sphere that ripples and swells with sound
 *   core      a smaller, brighter sphere inside, turning the other way
 *   dust      loose specks orbiting outside, pushed outwards by loud sound
 *   spectrum  a ring of 144 fine lines showing the pitch content of the sound
 *   orbits    two rings of particles circling the sphere, each led by a bright head
 *   motes     specks that stream into the orb while it works and out while it answers
 *   pulses    rings that expand outwards on loud peaks and whenever the state changes
 *
 * `level` (0..1 loudness) and `spectrum` (frequency data) are refs read every frame,
 * so the mic and VISION's own voice can drive the orb without re-rendering React.
 */

export type OrbPhase = "idle" | "listening" | "working" | "speaking";

interface OrbProps {
  level: MutableRefObject<number>;
  spectrum: MutableRefObject<Uint8Array | null>;
  phase: OrbPhase;
  /** Changing this re-reads the colours from CSS (--accent2-rgb, --accent-rgb, --ink-rgb). */
  theme: string;
}

/* A small repeatable random source, so the dust looks the same on every load. */
function seeded(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* Shell: rings of latitude, each started at a different angle so no seam shows. */
const SHELL = (() => {
  const rows = 84;
  const out: number[] = [];
  for (let i = 0; i < rows; i++) {
    const phi = ((i + 0.5) / rows) * Math.PI;
    const count = Math.max(6, Math.round(rows * 2 * Math.sin(phi)));
    for (let j = 0; j < count; j++) {
      const theta = (j / count) * Math.PI * 2 + i * 2.39996;
      out.push(Math.sin(phi) * Math.cos(theta), Math.cos(phi), Math.sin(phi) * Math.sin(theta));
    }
  }
  return new Float32Array(out);
})();

/* Core: an even spiral of points. */
const CORE = (() => {
  const count = 1500;
  const out = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const y = 1 - ((i + 0.5) / count) * 2;
    const ring = Math.sqrt(1 - y * y);
    const theta = i * 2.39996;
    out.set([Math.cos(theta) * ring, y, Math.sin(theta) * ring], i * 3);
  }
  return out;
})();

/* Dust: direction (x, y, z), distance from the centre, and its own orbit speed. */
const DUST = (() => {
  const count = 560;
  const rand = seeded(7);
  const out = new Float32Array(count * 5);
  for (let i = 0; i < count; i++) {
    const y = rand() * 2 - 1;
    const ring = Math.sqrt(1 - y * y);
    const theta = rand() * Math.PI * 2;
    // Flattened towards the equator, like a thin disc of debris.
    out.set(
      [Math.cos(theta) * ring, y * 0.45, Math.sin(theta) * ring, 1.2 + rand() * rand() * 0.85, 0.3 + rand() * 1.1],
      i * 5,
    );
  }
  return out;
})();

/* Orbits: distance from the centre, particles, tilt of the ring (two angles), turns per second. */
const ORBITS = [
  { rad: 1.4, count: 210, tiltX: 1.22, tiltZ: 0.38, speed: 0.55 },
  { rad: 1.56, count: 170, tiltX: 1.0, tiltZ: -0.62, speed: -0.36 },
];
const MOTES = 70;

const ALPHAS = 8; // depth steps, back to front
const HEATS = 5; // colour steps: second colour, accent, then white-hot
const TICKS = 144;
const TILT = 0.38;
const FOCAL = 3.2;

function readRgb(el: Element, name: string, fallback: [number, number, number]) {
  const parts = getComputedStyle(el)
    .getPropertyValue(name)
    .split(",")
    .map((p) => Number(p.trim()));
  return parts.length === 3 && parts.every((n) => Number.isFinite(n))
    ? (parts as [number, number, number])
    : fallback;
}

export default function Orb({ level, spectrum, phase }: OrbProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const phaseRef = useRef<OrbPhase>(phase);
  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    let accent: [number, number, number] = [99, 212, 255];
    let tickStyle = "";
    const styles: string[] = new Array(ALPHAS * HEATS).fill("");
    // The colour ramp runs second colour -> accent -> ink. Low points and the
    // underside take the second colour; peaks and loud sound run towards white.
    // Re-read a few times a second, so the orb follows the theme as it blends.
    const recolour = () => {
      accent = readRgb(canvas, "--accent-rgb", [99, 212, 255]);
      const accent2 = readRgb(canvas, "--accent2-rgb", accent);
      const ink = readRgb(canvas, "--ink-rgb", [238, 242, 255]);
      for (let a = 0; a < ALPHAS; a++) {
        for (let h = 0; h < HEATS; h++) {
          const mix = (h / (HEATS - 1)) * 2;
          const from = mix < 1 ? accent2 : accent;
          const to = mix < 1 ? accent : ink;
          const part = mix < 1 ? mix : mix - 1;
          const rgb = from.map((c, i) => Math.round(c + (to[i] - c) * part));
          const alpha = 0.08 + (a / (ALPHAS - 1)) * 0.92;
          styles[a * HEATS + h] = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha.toFixed(2)})`;
        }
      }
      accent = accent.map(Math.round) as [number, number, number];
      tickStyle = `rgba(${accent[0]},${accent[1]},${accent[2]},0.85)`;
    };
    recolour();
    const recolourTimer = window.setInterval(recolour, 120);
    const buckets: number[][] = styles.map(() => []);
    const ticks = new Float32Array(TICKS);

    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const cosT = Math.cos(TILT);
    const sinT = Math.sin(TILT);
    let size = 0;
    let dpr = 1;
    let raf = 0;
    let last = performance.now();
    let angle = 0.6;
    let time = 0;
    let spin = 0.14;
    let smooth = 0;
    let centre = 0;
    let radius = 0;
    let previous: OrbPhase = phaseRef.current;
    let sincePulse = 1;
    let flow = 0; // -1 streaming in, +1 streaming out, 0 none
    let flowShown = 0;
    const pulses: number[] = []; // age of each expanding ring, in seconds
    // Motes: angle, progress along the path (0 centre .. 1 rim), speed
    const motes = new Float32Array(MOTES * 3);
    for (let i = 0; i < MOTES; i++) motes.set([Math.random() * 6.28, Math.random(), 0.35 + Math.random() * 0.5], i * 3);

    /* Turn, tilt and project one point, then file it by depth and colour. */
    const plot = (
      x: number,
      y: number,
      z: number,
      r: number,
      cosA: number,
      sinA: number,
      sizeK: number,
      warmth: number,
      dim: number,
    ) => {
      const xr = x * cosA + z * sinA;
      const zr = -x * sinA + z * cosA;
      const yr = y * cosT - zr * sinT;
      const zt = y * sinT + zr * cosT;
      const scale = FOCAL / (FOCAL + zt * r);
      const depth = (1 - zt) / 2; // 0 at the back, 1 at the front
      const a = Math.min(ALPHAS - 1, Math.floor(depth * ALPHAS * dim));
      // Colour follows height (underside to top) plus whatever warmth the caller adds.
      const heat = Math.min(HEATS - 1, Math.max(0, Math.floor(((yr + 1) * 0.28 + warmth) * HEATS)));
      buckets[a * HEATS + heat].push(
        centre + xr * r * radius * scale,
        centre - yr * r * radius * scale,
        sizeK * (0.3 + depth * 0.72) * dpr * scale,
      );
    };

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const p = phaseRef.current;
      const speed = p === "working" ? 1.15 : p === "listening" ? 0.34 : p === "speaking" ? 0.28 : 0.14;
      spin += (speed - spin) * 0.06;
      smooth += (level.current - smooth) * 0.22;
      if (!reduce) {
        angle += spin * dt;
        time += dt * (p === "working" ? 1.9 : 1);
      }
      const amp = 0.06 + smooth * 0.3 + (p === "working" ? 0.05 : 0);
      for (const bucket of buckets) bucket.length = 0;

      // A ring pulses outwards when the state changes and on loud peaks.
      sincePulse += dt;
      if (p !== previous) {
        if (p !== "idle") pulses.push(0);
        if (p === "speaking") pulses.push(-0.22);
        previous = p;
        sincePulse = 0;
      } else if (level.current - smooth > 0.2 && sincePulse > 0.4) {
        pulses.push(0);
        sincePulse = 0;
      }
      flow = p === "working" ? -1 : p === "speaking" ? 1 : 0;
      flowShown += ((flow === 0 ? 0 : 1) - flowShown) * 0.08;

      // Shell
      let cosA = Math.cos(angle);
      let sinA = Math.sin(angle);
      for (let i = 0; i < SHELL.length; i += 3) {
        const x = SHELL[i];
        const y = SHELL[i + 1];
        const z = SHELL[i + 2];
        // Three slow waves travelling over the surface push points in and out.
        const wave =
          Math.sin(x * 2.2 + time * 0.7) * Math.cos(y * 1.9 - time * 0.5) +
          0.5 * Math.sin(z * 3.1 + time * 1.1 + x * 1.4) +
          0.3 * Math.sin((x + y + z) * 4.6 - time * 1.6);
        // Loud sound also scatters individual points a little, so the surface sparkles.
        const scatter = smooth * 0.032 * Math.sin(i * 12.9898 + time * 38);
        plot(x, y, z, 1 + amp * wave + scatter, cosA, sinA, 1, wave * amp * 2.4 + smooth * 0.4, 1);
      }

      // Core, turning the other way
      cosA = Math.cos(-angle * 1.7);
      sinA = Math.sin(-angle * 1.7);
      const coreSize = 0.36 + smooth * 0.16;
      for (let i = 0; i < CORE.length; i += 3) {
        const x = CORE[i];
        const y = CORE[i + 1];
        const z = CORE[i + 2];
        const wave = Math.sin(x * 4 + time * 1.8) * Math.cos(z * 4 - time * 1.3);
        plot(x, y, z, coreSize * (1 + (0.1 + smooth * 0.5) * wave), cosA, sinA, 0.8, 0.55, 0.75);
      }

      // Dust
      const push = 1 + smooth * 0.22;
      for (let i = 0; i < DUST.length; i += 5) {
        const turn = angle * DUST[i + 4] + i;
        plot(DUST[i], DUST[i + 1], DUST[i + 2], DUST[i + 3] * push, Math.cos(turn), Math.sin(turn), 0.62, -0.12, 0.5);
      }

      // Orbits: each ring turns as a whole, so its bright head travels round the sphere
      for (const orbit of ORBITS) {
        const cx = Math.cos(orbit.tiltX);
        const sx = Math.sin(orbit.tiltX);
        const cz = Math.cos(orbit.tiltZ);
        const sz = Math.sin(orbit.tiltZ);
        const turned = time * orbit.speed * (p === "working" ? 2.2 : 1);
        for (let j = 0; j < orbit.count; j++) {
          const a = (j / orbit.count) * Math.PI * 2 + turned;
          const x0 = Math.cos(a);
          const z0 = Math.sin(a);
          const y1 = -z0 * sx;
          const head = Math.max(0, 1 - (orbit.speed > 0 ? orbit.count - j : j) / (orbit.count * 0.14));
          plot(x0 * cz - y1 * sz, x0 * sz + y1 * cz, z0 * cx, orbit.rad, 1, 0, 0.5 + head * 1.1, head * 0.9 - 0.1, 0.5 + head * 0.5);
        }
      }

      ctx.clearRect(0, 0, size, size);
      // Dim, distant points first so the near ones sit on top. Tiny ones are squares, which is cheaper.
      const small = 1.05 * dpr;
      for (let b = 0; b < buckets.length; b++) {
        const bucket = buckets[b];
        if (!bucket.length) continue;
        ctx.fillStyle = styles[b];
        ctx.beginPath();
        for (let k = 0; k < bucket.length; k += 3) {
          const s = bucket[k + 2];
          if (s < small) {
            ctx.rect(bucket[k] - s, bucket[k + 1] - s, s * 2, s * 2);
          } else {
            ctx.moveTo(bucket[k] + s, bucket[k + 1]);
            ctx.arc(bucket[k], bucket[k + 1], s, 0, Math.PI * 2);
          }
        }
        ctx.fill();
      }

      // Motes: stream inwards while working, outwards while answering
      if (flowShown > 0.02) {
        ctx.fillStyle = tickStyle;
        for (let i = 0; i < MOTES; i++) {
          const o = i * 3;
          if (flow !== 0) motes[o + 1] = (motes[o + 1] + flow * motes[o + 2] * dt + 1) % 1;
          motes[o] += dt * (1.6 - motes[o + 1]) * 1.4;
          const reach = size * (0.09 + motes[o + 1] * 0.29);
          const s = (0.7 + motes[o + 1] * 0.9) * dpr;
          ctx.globalAlpha = flowShown * Math.sin(Math.PI * motes[o + 1]) * 0.9;
          ctx.fillRect(centre + Math.cos(motes[o]) * reach - s / 2, centre + Math.sin(motes[o]) * reach - s / 2, s, s);
        }
        ctx.globalAlpha = 1;
      }

      // Pulses
      for (let i = pulses.length - 1; i >= 0; i--) {
        pulses[i] += dt;
        const age = pulses[i];
        if (age > 1.5) {
          pulses.splice(i, 1);
          continue;
        }
        if (age < 0) continue;
        ctx.strokeStyle = `rgba(${accent[0]},${accent[1]},${accent[2]},${((1 - age / 1.5) * 0.55).toFixed(3)})`;
        ctx.lineWidth = Math.max(1, dpr * (2 - age));
        ctx.beginPath();
        ctx.arc(centre, centre, size * (0.26 + age * 0.15), 0, Math.PI * 2);
        ctx.stroke();
      }

      // Spectrum ring: real frequency data while there is sound, a travelling pulse while working
      const data = spectrum.current;
      const inner = size * 0.378;
      ctx.strokeStyle = tickStyle;
      ctx.lineWidth = Math.max(1, dpr * 0.9);
      ctx.beginPath();
      for (let k = 0; k < TICKS; k++) {
        const mirrored = k < TICKS / 2 ? k : TICKS - 1 - k;
        let target = 0;
        if (data && data.length) target = data[Math.min(data.length - 1, 2 + Math.floor(mirrored * 0.66))] / 255;
        else if (p === "working") target = 0.22 * (0.5 + 0.5 * Math.sin(k * 0.35 - time * 5));
        ticks[k] += (target - ticks[k]) * 0.35;
        const turn = (k / TICKS) * Math.PI * 2 - Math.PI / 2;
        const outer = inner + size * (0.004 + ticks[k] * 0.052);
        ctx.moveTo(centre + Math.cos(turn) * inner, centre + Math.sin(turn) * inner);
        ctx.lineTo(centre + Math.cos(turn) * outer, centre + Math.sin(turn) * outer);
      }
      ctx.stroke();

      if (!reduce) raf = requestAnimationFrame(frame);
    };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      dpr = Math.min(2, window.devicePixelRatio || 1);
      size = Math.max(1, Math.round(Math.min(rect.width, rect.height) * dpr));
      canvas.width = size;
      canvas.height = size;
      centre = size / 2;
      radius = size * 0.255;
      if (reduce) frame(performance.now());
    };

    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();
    if (!reduce) raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      window.clearInterval(recolourTimer);
      observer.disconnect();
    };
  }, [level, spectrum]);

  return <canvas ref={canvasRef} className="hud-orb" aria-hidden="true" />;
}