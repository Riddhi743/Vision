import { useEffect, useRef } from "react";
import type { MutableRefObject } from "react";
import "../styles/fx.css";

/* Signal: a small chart of loudness over the last six seconds, with the live spectrum
   behind it. `level` and `spectrum` are refs read while it draws, so sound never makes
   the rest of the screen redraw. */

type LevelRef = MutableRefObject<number>;
type SpectrumRef = MutableRefObject<Uint8Array | null>;

interface SignalProps {
  level: LevelRef;
  spectrum: SpectrumRef;
  /** Changing this re-reads the colours from CSS. */
  theme: string;
}

const SAMPLES = 180; // six seconds at 30 samples a second
const RATE = 1 / 30;

export function Signal({ level, spectrum }: SignalProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const css = getComputedStyle(canvas);
    const readAccent = () => css.getPropertyValue("--accent-rgb").trim() || "99, 212, 255";
    let accent = readAccent();
    const accentTimer = window.setInterval(() => {
      accent = readAccent();
    }, 120);
    const history = new Float32Array(SAMPLES);
    let head = 0;
    let taken = 0;
    let width = 1;
    let height = 1;
    let dpr = 1;
    let raf = 0;
    let last = performance.now();
    let owed = 0;
    let drawn = 0;

    const frame = (now: number) => {
      owed += Math.min(0.1, (now - last) / 1000);
      last = now;
      while (owed >= RATE) {
        owed -= RATE;
        history[head] = level.current;
        head = (head + 1) % SAMPLES;
        taken++;
      }
      // The chart gains 30 samples a second, so it is drawn 30 times a second, not 60.
      if (now - drawn < 30) {
        raf = requestAnimationFrame(frame);
        return;
      }
      drawn = now;
      const step = width / (SAMPLES - 1);
      ctx.clearRect(0, 0, width, height);

      // Grid: the vertical lines travel left with time
      ctx.strokeStyle = `rgba(${accent},0.13)`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = SAMPLES - (taken % 30); i > 0; i -= 30) {
        const x = Math.round(i * step) + 0.5;
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
      }
      for (let k = 1; k < 4; k++) {
        const y = Math.round((height * k) / 4) + 0.5;
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
      }
      ctx.stroke();

      // Spectrum, behind the line
      const data = spectrum.current;
      if (data && data.length) {
        const bars = 48;
        const bar = width / bars;
        ctx.fillStyle = `rgba(${accent},0.3)`;
        for (let b = 0; b < bars; b++) {
          const v = data[Math.min(data.length - 1, 1 + Math.floor((b * data.length * 0.7) / bars))] / 255;
          ctx.fillRect(b * bar + dpr, height - v * height, Math.max(1, bar - 2 * dpr), v * height);
        }
      }

      // Loudness over the last six seconds, newest on the right
      const floor = height - 2 * dpr;
      const reach = height - 8 * dpr;
      let y = floor;
      ctx.beginPath();
      for (let i = 0; i < SAMPLES; i++) {
        y = floor - history[(head + i) % SAMPLES] * reach;
        if (i === 0) ctx.moveTo(0, y);
        else ctx.lineTo(i * step, y);
      }
      ctx.strokeStyle = `rgba(${accent},0.95)`;
      ctx.lineWidth = 1.5 * dpr;
      ctx.stroke();
      ctx.lineTo(width, height);
      ctx.lineTo(0, height);
      ctx.closePath();
      ctx.fillStyle = `rgba(${accent},0.1)`;
      ctx.fill();

      // The newest sample, with a ring that breathes
      const beat = 0.5 + 0.5 * Math.sin(now / 260);
      ctx.fillStyle = `rgba(${accent},1)`;
      ctx.beginPath();
      ctx.arc(width - 3 * dpr, y, 2.4 * dpr, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = `rgba(${accent},${(0.5 - beat * 0.4).toFixed(3)})`;
      ctx.lineWidth = dpr;
      ctx.beginPath();
      ctx.arc(width - 3 * dpr, y, (4 + beat * 5) * dpr, 0, Math.PI * 2);
      ctx.stroke();

      raf = requestAnimationFrame(frame);
    };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      dpr = Math.min(2, window.devicePixelRatio || 1);
      width = Math.max(1, Math.round(rect.width * dpr));
      height = Math.max(1, Math.round(rect.height * dpr));
      canvas.width = width;
      canvas.height = height;
    };
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      window.clearInterval(accentTimer);
      observer.disconnect();
    };
  }, [level, spectrum]);

  return <canvas ref={canvasRef} className="hud-signal" aria-hidden="true" />;
}
