import { useEffect, useRef } from "react";
import type { MutableRefObject } from "react";
import type { OrbPhase } from "./Orb";

/*
 * Backdrop: a slow starfield behind the whole console.
 * Small stars twinkle, a few bright ones glow, and nearer stars drift faster
 * than distant ones. The drift speeds up while a request is running.
 * Now and then a shooting star crosses, and the whole sky shifts slightly
 * with the pointer, which gives it depth.
 * The nebula clouds are plain CSS (see .hud-haze in hud.css).
 */

interface BackdropProps {
  level: MutableRefObject<number>;
  phase: OrbPhase;
  /** Changing this re-reads the colours from CSS. */
  theme: string;
}

const STARS = 520;
const BRIGHT = 22; // the first few stars are larger and glow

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
    const readTints = () =>
      ["--ink-rgb", "--ink-rgb", "--accent-rgb", "--accent2-rgb"].map(
        (name) => css.getPropertyValue(name).trim() || "238, 242, 255",
      );
    // Re-read a few times a second, so the stars follow the theme as it blends.
    let tints = readTints();
    const tintTimer = window.setInterval(() => {
      tints = readTints();
    }, 120);
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    // x, y (0..1), depth (0.2..1), twinkle rate, twinkle offset, tint index
    const stars = new Float32Array(STARS * 6);
    for (let i = 0; i < STARS; i++) {
      stars.set(
        [
          Math.random(),
          Math.random(),
          i < BRIGHT ? 1 : 0.2 + Math.random() * Math.random() * 0.8,
          0.5 + Math.random() * 1.8,
          Math.random() * 6.28,
          Math.floor(Math.random() * tints.length),
        ],
        i * 6,
      );
    }

    let width = 0;
    let height = 0;
    let dpr = 1;
    let raf = 0;
    let last = performance.now();
    let time = 0;
    let pace = 1;
    let glow = 0;
    // Pointer position (-0.5..0.5), eased, used to shift near stars more than far ones
    let aimX = 0;
    let aimY = 0;
    let lookX = 0;
    let lookY = 0;
    // Shooting stars: x, y, direction x, direction y, age
    const meteors: number[][] = [];
    let nextMeteor = 3 + Math.random() * 5;
    const root = canvas.parentElement;

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      pace += ((phaseRef.current === "working" ? 7 : 1) - pace) * 0.04;
      glow += (level.current - glow) * 0.1;
      if (!reduce) time += dt;

      lookX += (aimX - lookX) * 0.05;
      lookY += (aimY - lookY) * 0.05;
      root?.style.setProperty("--look-x", lookX.toFixed(3));
      root?.style.setProperty("--look-y", lookY.toFixed(3));

      ctx.clearRect(0, 0, width, height);
      for (let i = 0; i < STARS; i++) {
        const o = i * 6;
        const depth = stars[o + 2];
        if (!reduce) stars[o] = (stars[o] - 0.0022 * depth * dt * pace + 1) % 1;
        const x = stars[o] * width - lookX * depth * 34 * dpr;
        const y = stars[o + 1] * height - lookY * depth * 22 * dpr;
        const twinkle = 0.55 + 0.45 * Math.sin(time * stars[o + 3] + stars[o + 4]);
        const tint = tints[stars[o + 5]];
        const alpha = Math.min(1, (0.32 + depth * 0.68) * twinkle * (1 + glow * 0.5));

        if (i < BRIGHT) {
          const r = (1.3 + (i % 4) * 0.3) * dpr;
          ctx.fillStyle = `rgba(${tint},${(alpha * 0.07).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(x, y, r * 6, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = `rgba(${tint},${(alpha * 0.22).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(x, y, r * 2.6, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = `rgba(${tint},${alpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fill();
        } else {
          const size = (0.8 + depth * 1.2) * dpr;
          ctx.fillStyle = `rgba(${tint},${alpha.toFixed(3)})`;
          ctx.fillRect(x - size / 2, y - size / 2, size, size);
        }
      }

      // Shooting stars: rare when idle, frequent while a request is running
      if (!reduce) {
        nextMeteor -= dt * (pace > 2 ? 4 : 1);
        if (nextMeteor <= 0) {
          const angle = 0.35 + Math.random() * 0.5;
          meteors.push([Math.random() * width * 0.9, Math.random() * height * 0.45, Math.cos(angle), Math.sin(angle), 0]);
          nextMeteor = 5 + Math.random() * 8;
        }
        for (let i = meteors.length - 1; i >= 0; i--) {
          const m = meteors[i];
          m[4] += dt;
          if (m[4] > 0.9) {
            meteors.splice(i, 1);
            continue;
          }
          const travelled = m[4] * 900 * dpr;
          const tail = Math.min(travelled, 150 * dpr);
          const hx = m[0] + m[2] * travelled;
          const hy = m[1] + m[3] * travelled;
          const fade = Math.sin((m[4] / 0.9) * Math.PI);
          const streak = ctx.createLinearGradient(hx, hy, hx - m[2] * tail, hy - m[3] * tail);
          streak.addColorStop(0, `rgba(${tints[0]},${(0.9 * fade).toFixed(3)})`);
          streak.addColorStop(1, `rgba(${tints[2]},0)`);
          ctx.strokeStyle = streak;
          ctx.lineWidth = 1.4 * dpr;
          ctx.beginPath();
          ctx.moveTo(hx, hy);
          ctx.lineTo(hx - m[2] * tail, hy - m[3] * tail);
          ctx.stroke();
        }
      }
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
      if (reduce) frame(performance.now());
    };

    window.addEventListener("resize", resize);
    if (!reduce) window.addEventListener("pointermove", aim, { passive: true });
    resize();
    if (!reduce) raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      window.clearInterval(tintTimer);
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", aim);
    };
  }, [level]);

  return <canvas ref={canvasRef} className="hud-backdrop" aria-hidden="true" />;
}