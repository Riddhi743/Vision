import { useEffect, useRef } from "react";
import type { MutableRefObject } from "react";
import type { OrbPhase } from "./Orb";

/*
 * Backdrop: the chart the wave is drawn on, behind the whole console.
 *
 *   polar grid   fine circles and spokes centred on the wave, turning very slowly
 *   marks        small plus signs on a square lattice
 *   numerals     large, faint figures scattered near the wave, changing now and then
 *
 * The grid brightens a little with sound and turns faster while a request runs.
 * Everything shifts slightly with the pointer, which gives it depth.
 * Colours come from the theme and are re-read as it blends.
 */

interface BackdropProps {
  level: MutableRefObject<number>;
  phase: OrbPhase;
  /** Changing this re-reads the colours from CSS. */
  theme: string;
}

const RING = 62; // CSS px between circles
const SPOKES = 24;
const LATTICE = 190; // CSS px between plus marks
/* Faint figures: position from the centre as a share of the window, and size in CSS px. */
const FIGURES = [
  { x: -0.4, y: -0.02, size: 30 },
  { x: -0.31, y: 0.05, size: 44 },
  { x: -0.22, y: 0.12, size: 54 },
  { x: -0.17, y: -0.1, size: 26 },
  { x: -0.08, y: 0.03, size: 40 },
  { x: 0.09, y: -0.12, size: 56 },
  { x: 0.16, y: 0.02, size: 62 },
  { x: 0.25, y: 0.1, size: 70 },
  { x: 0.33, y: -0.04, size: 34 },
  { x: 0.41, y: 0.07, size: 24 },
];

export default function Backdrop({ level, phase }: BackdropProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const phaseRef = useRef<OrbPhase>(phase);
  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const css = getComputedStyle(canvas);
    const read = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
    let line = "54, 214, 231";
    let ink = "244, 246, 250";
    let hot = "#ff6b6b";
    const recolour = () => {
      line = read("--wave1", line);
      ink = read("--ink-rgb", ink);
      hot = read("--hot", hot);
    };
    recolour();
    const tintTimer = window.setInterval(recolour, 120);
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let width = 0;
    let height = 0;
    let dpr = 1;
    let raf = 0;
    let last = performance.now();
    let turn = 0;
    let pace = 1;
    let glow = 0;
    // The grid is centred on the wave, which sits between the side panels.
    let cx = 0;
    let cy = 0;
    // Pointer position (-0.5..0.5), eased
    let aimX = 0;
    let aimY = 0;
    let lookX = 0;
    let lookY = 0;
    const figures = FIGURES.map(() => String(Math.floor(Math.random() * 100)));
    let nextFigure = 1.5;
    const root = canvas.parentElement;

    const locate = () => {
      const stage = root?.querySelector(".hud-stage")?.getBoundingClientRect();
      cx = (stage ? stage.left + stage.width / 2 : window.innerWidth / 2) * dpr;
      cy = (stage ? stage.top + stage.height / 2 : window.innerHeight / 2) * dpr;
    };

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      pace += ((phaseRef.current === "working" ? 6 : 1) - pace) * 0.04;
      glow += (level.current - glow) * 0.1;
      if (!reduce) turn += dt * 0.012 * pace;

      lookX += (aimX - lookX) * 0.05;
      lookY += (aimY - lookY) * 0.05;
      root?.style.setProperty("--look-x", lookX.toFixed(3));
      root?.style.setProperty("--look-y", lookY.toFixed(3));
      const ox = cx - lookX * 26 * dpr;
      const oy = cy - lookY * 18 * dpr;

      ctx.clearRect(0, 0, width, height);

      // Polar grid
      const far = Math.hypot(Math.max(ox, width - ox), Math.max(oy, height - oy));
      const strength = 0.11 + glow * 0.12;
      ctx.lineWidth = dpr;
      ctx.strokeStyle = `rgba(${line},${strength.toFixed(3)})`;
      ctx.beginPath();
      for (let r = RING * dpr; r < far; r += RING * dpr) {
        ctx.moveTo(ox + r, oy);
        ctx.arc(ox, oy, r, 0, Math.PI * 2);
      }
      for (let s = 0; s < SPOKES; s++) {
        const a = turn + (s / SPOKES) * Math.PI * 2;
        ctx.moveTo(ox + Math.cos(a) * RING * dpr, oy + Math.sin(a) * RING * dpr);
        ctx.lineTo(ox + Math.cos(a) * far, oy + Math.sin(a) * far);
      }
      ctx.stroke();
      // Every fourth circle is a little stronger, with degree ticks.
      ctx.strokeStyle = `rgba(${line},${(strength * 1.7).toFixed(3)})`;
      ctx.beginPath();
      for (let r = RING * 4 * dpr; r < far; r += RING * 4 * dpr) {
        ctx.moveTo(ox + r, oy);
        ctx.arc(ox, oy, r, 0, Math.PI * 2);
        for (let k = 0; k < 72; k++) {
          const a = turn + (k / 72) * Math.PI * 2;
          const inner = r - (k % 6 === 0 ? 7 : 3) * dpr;
          ctx.moveTo(ox + Math.cos(a) * inner, oy + Math.sin(a) * inner);
          ctx.lineTo(ox + Math.cos(a) * r, oy + Math.sin(a) * r);
        }
      }
      ctx.stroke();

      // Plus marks
      const gap = LATTICE * dpr;
      const arm = 4 * dpr;
      ctx.strokeStyle = hot;
      ctx.globalAlpha = 0.75;
      ctx.beginPath();
      for (let x = (ox % gap) - gap; x < width + gap; x += gap) {
        for (let y = (oy % gap) - gap; y < height + gap; y += gap) {
          ctx.moveTo(x - arm, y);
          ctx.lineTo(x + arm, y);
          ctx.moveTo(x, y - arm);
          ctx.lineTo(x, y + arm);
        }
      }
      ctx.stroke();
      ctx.globalAlpha = 1;

      // Faint figures
      if (!reduce) {
        nextFigure -= dt * pace;
        if (nextFigure <= 0) {
          figures[Math.floor(Math.random() * figures.length)] = String(Math.floor(Math.random() * 100));
          nextFigure = 0.8 + Math.random() * 1.6;
        }
      }
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = `rgba(${ink},${(0.085 + glow * 0.08).toFixed(3)})`;
      FIGURES.forEach((f, i) => {
        ctx.font = `${Math.round(f.size * dpr)}px "B612 Mono", ui-monospace, monospace`;
        ctx.fillText(figures[i], ox + f.x * width - lookX * 14 * dpr, oy + f.y * height - lookY * 10 * dpr);
      });

      if (!reduce) raf = requestAnimationFrame(frame);
    };

    const aim = (e: PointerEvent) => {
      aimX = e.clientX / window.innerWidth - 0.5;
      aimY = e.clientY / window.innerHeight - 0.5;
    };

    const resize = () => {
      dpr = Math.min(1.5, window.devicePixelRatio || 1);
      width = Math.round(window.innerWidth * dpr);
      height = Math.round(window.innerHeight * dpr);
      canvas.width = width;
      canvas.height = height;
      locate();
      if (reduce) frame(performance.now());
    };

    window.addEventListener("resize", resize);
    if (!reduce) window.addEventListener("pointermove", aim, { passive: true });
    // The layout settles a moment after the first paint (fonts, panels), so look again.
    const locateTimer = window.setInterval(locate, 1000);
    resize();
    if (!reduce) raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      window.clearInterval(tintTimer);
      window.clearInterval(locateTimer);
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", aim);
    };
  }, [level]);

  return <canvas ref={canvasRef} className="hud-backdrop" aria-hidden="true" />;
}
