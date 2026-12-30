import { useEffect, useRef } from "react";
import type { MutableRefObject } from "react";
import type { OrbPhase } from "./Orb";

/*
 * VoiceLines: thin horizontal waves that run across the stage, through the
 * microphone button.
 *
 * Several lines share one centre line. Each is a few sine waves added
 * together, with its own speed and height, so they cross and part as they
 * travel. They are pinched flat at both edges and run from cyan on the left
 * to violet and pink on the right.
 *
 *   idle       a slow, shallow swell
 *   listening  height follows the loudness of the voice, and the pitch
 *              content shapes where along the line it is tallest
 *   working    faster, tighter ripples
 *   speaking   follows the reply's voice
 *
 * `level` (0..1 loudness) and `spectrum` (frequency data) are refs read every
 * frame, so sound drives the lines without re-rendering React.
 */

interface VoiceLinesProps {
  level: MutableRefObject<number>;
  spectrum: MutableRefObject<Uint8Array | null>;
  phase: OrbPhase;
}

/* Each line: cycles across the stage, travel speed, share of the full height, opacity, width. */
const LINES = [
  { cycles: 1.6, speed: 0.9, reach: 1.0, alpha: 0.95, width: 2.2 },
  { cycles: 2.3, speed: -1.2, reach: 0.78, alpha: 0.7, width: 1.6 },
  { cycles: 3.1, speed: 1.5, reach: 0.6, alpha: 0.55, width: 1.3 },
  { cycles: 1.1, speed: -0.6, reach: 0.9, alpha: 0.4, width: 1.2 },
  { cycles: 4.2, speed: 2.0, reach: 0.42, alpha: 0.35, width: 1 },
  { cycles: 2.8, speed: -1.7, reach: 0.52, alpha: 0.28, width: 1 },
];
const STOPS: [number, string][] = [
  [0, "rgba(34,211,238,0)"], // the ends fade out
  [0.12, "#22d3ee"],
  [0.38, "#3b82f6"],
  [0.62, "#8b5cf6"],
  [0.88, "#e056f5"],
  [1, "rgba(224,86,245,0)"],
];
const BINS = 32; // pitch bands that shape the lines along their length
const STEP = 4; // CSS pixels between points on a line

export default function VoiceLines({ level, spectrum, phase }: VoiceLinesProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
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
    let pace = 1; // eased, so the lines speed up and slow down instead of jumping
    let travelled = 0;
    let last = 0;
    const shape = new Array(BINS).fill(0);

    const draw = (ms: number) => {
      frame = requestAnimationFrame(draw);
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
      smooth += (level.current - smooth) * 0.2;
      pace += ((now === "working" ? 2.6 : now === "idle" ? 1 : 1.6) - pace) * 0.05;
      if (!still) travelled += dt * pace;

      // Where along the line it is tallest: low pitches near the middle, high ones outward.
      const bins = spectrum.current;
      for (let b = 0; b < BINS; b++) {
        const want = bins && bins.length ? bins[Math.min(bins.length - 1, Math.floor((b / BINS) * bins.length * 0.6))] / 255 : 0;
        shape[b] += (want - shape[b]) * 0.25;
      }

      const mid = height / 2;
      const base = now === "working" ? 0.6 : now === "idle" ? 0.42 : 0.36;
      const amp = Math.min(1, base + smooth * 0.95) * height * 0.44;
      const paint = ctx.createLinearGradient(0, 0, width, 0);
      for (const [at, colour] of STOPS) paint.addColorStop(at, colour);

      ctx.clearRect(0, 0, width, height);
      ctx.globalCompositeOperation = "lighter";
      ctx.strokeStyle = paint;
      ctx.lineJoin = "round";
      for (let l = 0; l < LINES.length; l++) {
        const line = LINES[l];
        const tight = now === "working" ? 1.5 : 1;
        ctx.globalAlpha = line.alpha;
        ctx.lineWidth = line.width * dpr;
        ctx.shadowColor = l % 2 ? "#8b5cf6" : "#38bdf8";
        ctx.shadowBlur = (l === 0 ? 16 : 8) * dpr;
        ctx.beginPath();
        for (let px = 0; px <= width + STEP * dpr; px += STEP * dpr) {
          const x = Math.min(1, px / width); // 0..1 across
          const pinch = Math.sin(Math.PI * x) ** 0.9; // flat at both edges
          const out = Math.abs(x - 0.5) * 2; // 0 at the middle, 1 at the edge
          const band = shape[Math.min(BINS - 1, Math.floor(out * BINS))];
          const a = x * line.cycles * tight * Math.PI * 2;
          const wave =
            Math.sin(a + travelled * line.speed * 2) * 0.62 +
            Math.sin(a * 2.3 - travelled * line.speed * 3.1 + l) * 0.26 +
            Math.sin(a * 4.7 + travelled * line.speed * 4.3 + l * 2) * 0.12;
          const y = mid + wave * pinch * line.reach * amp * (0.75 + band * 0.9);
          if (px === 0) ctx.moveTo(px, y);
          else ctx.lineTo(px, y);
        }
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      ctx.shadowBlur = 0;
      ctx.globalCompositeOperation = "source-over";
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [level, spectrum]);

  return <canvas ref={canvasRef} className="dash-bars" aria-hidden="true" />;
}
