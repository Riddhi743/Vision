import { useEffect, useRef } from "react";
import type { MutableRefObject } from "react";
import type { OrbPhase } from "./Orb";

/*
 * Wave: the voice element in the middle of the console.
 *
 * Four translucent ribbons of colour flow across the stage. Each ribbon is the
 * area between two slow curves that cross and part, filled with a gradient and
 * threaded with fine strands, and the ribbons are blended so that overlaps
 * glow. Small sample tags hang off the crests with live readings.
 *
 *   idle       a slow, shallow swell
 *   listening  height follows the loudness of the voice; the pitch content
 *              shapes where along the wave it is tallest
 *   working    faster, with a steady travelling ripple
 *   speaking   follows the reply's voice
 *
 * `level` (0..1 loudness) and `spectrum` (frequency data) are refs read every
 * frame, so sound drives the wave without re-rendering React. Colours come
 * from the theme (--wave1..4, --ink-rgb) and are re-read as the theme blends.
 */

interface WaveProps {
  level: MutableRefObject<number>;
  spectrum: MutableRefObject<Uint8Array | null>;
  phase: OrbPhase;
  /** Shown on one of the tags, e.g. "42 ms". */
  link: string;
}

type Rgb = [number, number, number];

/* One curve is three sine waves added up: [cycles across the stage, speed, start angle, weight]. */
type Curve = [number, number, number, number][];
const curve = (seed: number): Curve => {
  const r = (n: number) => {
    const x = Math.sin(seed * 127.1 + n * 311.7) * 43758.5453;
    return x - Math.floor(x);
  };
  return [
    [0.9 + r(1) * 0.7, 0.5 + r(2) * 0.5, r(3) * 6.28, 0.52],
    [1.9 + r(4) * 1.2, -(0.7 + r(5) * 0.6), r(6) * 6.28, 0.31],
    [3.4 + r(7) * 1.6, 1.0 + r(8) * 0.8, r(9) * 6.28, 0.17],
  ];
};

/* Each ribbon: its two edges, the two theme colours it runs between, and its share of the height. */
const RIBBONS = [
  { a: curve(1), b: curve(2), from: 0, to: 2, reach: 1.0 },
  { a: curve(3), b: curve(4), from: 1, to: 3, reach: 0.86 },
  { a: curve(5), b: curve(6), from: 2, to: 1, reach: 0.72 },
  { a: curve(7), b: curve(8), from: 3, to: 0, reach: 0.6 },
];
const STRANDS = 9; // fine lines drawn inside each ribbon
const BINS = 40; // pitch bands that shape the wave along its length

/* Sample tags: where along the wave, above or below, and which ribbon edge they follow. */
const TAGS = [
  { x: 0.1, up: true, ribbon: 1 },
  { x: 0.2, up: false, ribbon: 0 },
  { x: 0.31, up: true, ribbon: 0 },
  { x: 0.42, up: true, ribbon: 2 },
  { x: 0.5, up: false, ribbon: 1 },
  { x: 0.59, up: true, ribbon: 3 },
  { x: 0.7, up: false, ribbon: 0 },
  { x: 0.8, up: true, ribbon: 1 },
  { x: 0.9, up: false, ribbon: 2 },
];

function readRgb(el: Element, name: string, fallback: Rgb): Rgb {
  const parts = getComputedStyle(el)
    .getPropertyValue(name)
    .split(",")
    .map((p) => Math.round(Number(p.trim())));
  return parts.length === 3 && parts.every((n) => Number.isFinite(n)) ? (parts as Rgb) : fallback;
}

export default function Wave({ level, spectrum, phase, link }: WaveProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const phaseRef = useRef<OrbPhase>(phase);
  const linkRef = useRef(link);
  useEffect(() => {
    phaseRef.current = phase;
    linkRef.current = link;
  }, [phase, link]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    let colours: Rgb[] = [
      [0, 240, 255],
      [255, 43, 214],
      [157, 77, 255],
      [255, 94, 58],
    ];
    let ink: Rgb = [244, 246, 250];
    const recolour = () => {
      colours = [1, 2, 3, 4].map((n, i) => readRgb(canvas, `--wave${n}`, colours[i]));
      ink = readRgb(canvas, "--ink-rgb", ink);
    };
    recolour();
    const recolourTimer = window.setInterval(recolour, 120);

    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let width = 1;
    let height = 1;
    let dpr = 1;
    let raf = 0;
    let last = performance.now();
    let time = 0;
    let pace = 0.35;
    let smooth = 0;
    let kick = 0; // a short swell whenever the state changes
    let previous: OrbPhase = phaseRef.current;
    const bins = new Float32Array(BINS);
    const readings = TAGS.map(() => "");
    let nextReading = 0;

    const at = (c: Curve, x: number) => {
      let y = 0;
      for (const [cycles, speed, start, weight] of c) y += weight * Math.sin(x * cycles * 6.2832 + time * speed + start);
      return y;
    };

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const p = phaseRef.current;
      pace += ((p === "working" ? 1.7 : p === "listening" ? 0.8 : p === "speaking" ? 0.9 : 0.35) - pace) * 0.05;
      smooth += (level.current - smooth) * 0.2;
      if (p !== previous) {
        previous = p;
        if (p !== "idle") kick = 1;
      }
      kick *= 0.94;
      if (!reduce) time += dt * pace * 2;

      // Pitch content, low notes in the middle and high notes towards the ends.
      const data = spectrum.current;
      for (let i = 0; i < BINS; i++) {
        let target = 0;
        if (data && data.length) target = data[Math.min(data.length - 1, 2 + Math.floor(i * 1.4))] / 255;
        else if (p === "working") target = 0.35 * (0.5 + 0.5 * Math.sin(i * 0.5 - time * 2.2));
        bins[i] += (target - bins[i]) * 0.25;
      }

      const mid = height / 2;
      const reach = height * 0.44;
      const amp = Math.min(1, 0.46 + smooth * 0.7 + kick * 0.18 + (p === "working" ? 0.1 : 0));
      const step = Math.max(4, Math.round(5 * dpr));
      const count = Math.ceil(width / step) + 1;
      /* How tall the wave may be at x (0..1): pinched at both ends, lifted where the sound is. */
      const shape = (x: number) => {
        const edge = Math.pow(Math.sin(Math.PI * Math.min(1, Math.max(0, x))), 0.75);
        // Blend between neighbouring pitch bands, so the outline stays smooth.
        const f = Math.min(BINS - 1.001, Math.max(0, Math.abs(x - 0.5) * 2 * BINS - 0.5));
        const lo = Math.floor(f);
        const bin = bins[lo] + (bins[lo + 1] - bins[lo]) * (f - lo);
        return edge * (0.62 + bin * 0.6) * amp * reach;
      };

      ctx.clearRect(0, 0, width, height);

      // The still line the wave rises from.
      ctx.strokeStyle = `rgba(${ink.join(",")},0.16)`;
      ctx.lineWidth = dpr;
      ctx.beginPath();
      ctx.moveTo(0, mid);
      ctx.lineTo(width, mid);
      ctx.stroke();

      ctx.globalCompositeOperation = "screen"; // overlapping ribbons add up to a glow
      const top = new Float32Array(count);
      const bottom = new Float32Array(count);
      const edges: Float32Array[][] = [];
      for (const ribbon of RIBBONS) {
        for (let i = 0; i < count; i++) {
          const x = (i * step) / width;
          const tall = shape(x) * ribbon.reach;
          top[i] = mid + at(ribbon.a, x) * tall;
          bottom[i] = mid + at(ribbon.b, x) * tall;
        }
        edges.push([top.slice(), bottom.slice()]);
        const from = colours[ribbon.from].join(",");
        const to = colours[ribbon.to].join(",");

        const fill = ctx.createLinearGradient(0, 0, width, 0);
        fill.addColorStop(0, `rgba(${from},0.05)`);
        fill.addColorStop(0.28, `rgba(${from},0.72)`);
        fill.addColorStop(0.62, `rgba(${to},0.72)`);
        fill.addColorStop(1, `rgba(${to},0.05)`);
        ctx.fillStyle = fill;
        ctx.beginPath();
        ctx.moveTo(0, top[0]);
        for (let i = 1; i < count; i++) ctx.lineTo(i * step, top[i]);
        for (let i = count - 1; i >= 0; i--) ctx.lineTo(i * step, bottom[i]);
        ctx.closePath();
        ctx.fill();

        // Fine strands between the two edges, like the weave of a ribbon.
        ctx.lineWidth = Math.max(1, dpr * 0.7);
        ctx.strokeStyle = `rgba(${ink.join(",")},0.09)`;
        ctx.beginPath();
        for (let s = 1; s < STRANDS; s++) {
          const k = s / STRANDS;
          ctx.moveTo(0, top[0] + (bottom[0] - top[0]) * k);
          for (let i = 1; i < count; i++) ctx.lineTo(i * step, top[i] + (bottom[i] - top[i]) * k);
        }
        ctx.stroke();

        // Bright edges.
        const line = ctx.createLinearGradient(0, 0, width, 0);
        line.addColorStop(0, `rgba(${from},0)`);
        line.addColorStop(0.3, `rgba(${from},0.95)`);
        line.addColorStop(0.7, `rgba(${to},0.95)`);
        line.addColorStop(1, `rgba(${to},0)`);
        ctx.strokeStyle = line;
        ctx.lineWidth = Math.max(1, dpr * 1.5);
        // Neon: the edges throw a soft glow of their own colour.
        ctx.shadowColor = `rgba(${from},0.9)`;
        ctx.shadowBlur = 20 * dpr;
        ctx.beginPath();
        ctx.moveTo(0, top[0]);
        for (let i = 1; i < count; i++) ctx.lineTo(i * step, top[i]);
        ctx.moveTo(0, bottom[0]);
        for (let i = 1; i < count; i++) ctx.lineTo(i * step, bottom[i]);
        ctx.stroke();
        ctx.shadowBlur = 0;
      }
      ctx.globalCompositeOperation = "source-over";

      // Sample tags: a leader line from a crest to a small label with a live reading.
      nextReading -= dt;
      const fresh = nextReading <= 0;
      if (fresh) nextReading = 0.45;
      ctx.font = `${Math.round(9 * dpr)}px "B612 Mono", ui-monospace, monospace`;
      ctx.textBaseline = "middle";
      ctx.lineWidth = dpr;
      TAGS.forEach((tag, n) => {
        const i = Math.min(count - 1, Math.round((tag.x * width) / step));
        const [a, b] = edges[tag.ribbon];
        const y = tag.up ? Math.min(a[i], b[i]) : Math.max(a[i], b[i]);
        const away = (mid - y) / reach; // -1..1, how far the crest is from the still line
        if (fresh) {
          readings[n] =
            n === 4
              ? `LINK ${linkRef.current}`
              : n === 2
                ? `LEVEL ${Math.round(smooth * 100)}%`
                : `SAMPLE ${n + 1}.${Math.abs(Math.round(away * 99))}.${Math.round(bins[(n * 4) % BINS] * 9)}`;
        }
        const x = tag.x * width;
        const lead = (18 + (n % 2) * 20) * dpr * (tag.up ? -1 : 1);
        const text = readings[n];
        const w = ctx.measureText(text).width + 8 * dpr;
        const h = 13 * dpr;
        const boxY = y + lead + (tag.up ? -h : 0);
        ctx.strokeStyle = `rgba(${ink.join(",")},0.4)`;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x, y + lead);
        ctx.stroke();
        ctx.fillStyle = `rgba(${ink.join(",")},0.85)`;
        ctx.fillRect(x - dpr * 1.5, y - dpr * 1.5, dpr * 3, dpr * 3);
        ctx.fillStyle = "rgba(22,24,27,0.82)"; // dark plate, so the reading stays legible over the ribbons
        ctx.fillRect(x - w / 2, boxY, w, h);
        ctx.strokeRect(x - w / 2, boxY, w, h);
        ctx.fillStyle = `rgba(${ink.join(",")},0.82)`;
        ctx.fillText(text, x - w / 2 + 4 * dpr, boxY + h / 2);
      });

      if (!reduce) raf = requestAnimationFrame(frame);
    };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      dpr = Math.min(2, window.devicePixelRatio || 1);
      width = Math.max(1, Math.round(rect.width * dpr));
      height = Math.max(1, Math.round(rect.height * dpr));
      canvas.width = width;
      canvas.height = height;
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

  return <canvas ref={canvasRef} className="hud-wave" aria-hidden="true" />;
}
