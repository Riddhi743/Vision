import { useEffect, useRef } from "react";
import type { MutableRefObject } from "react";
import "./fx.css";

/*
 * Extra moving instruments for the console. All of them are decoration or live readouts:
 *
 *   ScreenFx   a drifting grid and a scan line behind the glass
 *   Reticle    extra rings, a radar sweep and corner brackets around the orb
 *   Callouts   four small live readouts in the corners of the scope
 *   Wires      lines from the rails to the orb, with pulses that follow the request
 *   Tapes      two scrolling scales beside the orb with a pointer at the sound level
 *   Equalizer  five bars beside the status line
 *   Signal     a chart of loudness over time with the live spectrum behind it
 *
 * Motion that follows sound reads --level (set on .hud every frame) or the level ref.
 */

type LevelRef = MutableRefObject<number>;
type SpectrumRef = MutableRefObject<Uint8Array | null>;

export function ScreenFx() {
  return (
    <div className="hud-fx" aria-hidden="true">
      <div className="hud-grid">
        <i />
      </div>
      <div className="hud-scan" />
    </div>
  );
}

const TEETH = Array.from({ length: 48 }, (_, i) => i * 7.5);
const LEADERS = [
  [34, 34, 50, 50],
  [366, 34, 350, 50],
  [34, 366, 50, 350],
  [366, 366, 350, 350],
];

export function Reticle() {
  return (
    <>
      <div className="hud-sweep" aria-hidden="true" />
      <svg className="hud-reticle" viewBox="0 0 400 400" aria-hidden="true">
        {/* Slanted teeth just outside the sphere, like a turbine */}
        <g className="hud-rt-teeth">
          {TEETH.map((turn) => (
            <line key={turn} x1="200" y1="65" x2="206" y2="57" transform={`rotate(${turn} 200 200)`} />
          ))}
        </g>
        {/* Segmented ring the spectrum grows from, with three bright chasers */}
        <g className="hud-rt-seg">
          <circle cx="200" cy="200" r="147" pathLength="360" strokeDasharray="26 4" />
        </g>
        <g className="hud-rt-chase">
          <circle cx="200" cy="200" r="147" pathLength="360" strokeDasharray="9 111" />
        </g>
        <g className="hud-rt-dots">
          <circle cx="200" cy="200" r="174" pathLength="360" strokeDasharray="0.5 2.5" />
        </g>
        {/* Outer arcs and markers */}
        <g className="hud-rt-arcs">
          <circle cx="200" cy="200" r="198" pathLength="360" strokeDasharray="86 34" />
          <circle className="is-thick" cx="200" cy="200" r="198" pathLength="360" strokeDasharray="7 113" />
        </g>
        <g className="hud-rt-marks">
          {[0, 120, 240].map((turn) => (
            <polygon key={turn} points="200,-2 196,-8 204,-8" transform={`rotate(${turn} 200 200)`} />
          ))}
        </g>
        <g className="hud-rt-cross">
          {[0, 90, 180, 270].map((turn) => (
            <line key={turn} x1="200" y1="-3" x2="200" y2="-9" transform={`rotate(${turn} 200 200)`} />
          ))}
        </g>
        <g className="hud-rt-leaders">
          {LEADERS.map(([x1, y1, x2, y2], i) => (
            <g key={i}>
              <line x1={x1} y1={y1} x2={x2} y2={y2} />
              <circle cx={x2} cy={y2} r="2.2" style={{ animationDelay: `${i * 0.4}s` }} />
            </g>
          ))}
        </g>
      </svg>
      {(["tl", "tr", "bl", "br"] as const).map((corner) => (
        <span key={corner} className={`hud-brk is-${corner}`} aria-hidden="true" />
      ))}
    </>
  );
}

function clock(seconds: number) {
  const part = (n: number) => String(Math.floor(n)).padStart(2, "0");
  return `${part(seconds / 3600)}:${part((seconds / 60) % 60)}:${part(seconds % 60)}`;
}

interface CalloutsProps {
  level: LevelRef;
  spectrum: SpectrumRef;
  /** Backend link, already worded, e.g. "12 ms" or "Offline". */
  link: string;
}

export function Callouts({ level, spectrum, link }: CalloutsProps) {
  const levelEl = useRef<HTMLElement>(null);
  const peakEl = useRef<HTMLElement>(null);
  const timeEl = useRef<HTMLElement>(null);

  useEffect(() => {
    const started = performance.now();
    const write = (el: HTMLElement | null, text: string) => {
      if (el && el.textContent !== text) el.textContent = text;
    };
    const update = () => {
      write(levelEl.current, `${String(Math.round(level.current * 100)).padStart(3, "0")} %`);
      const data = spectrum.current;
      let peak = -1;
      let most = 40; // ignore the noise floor
      if (data) {
        for (let i = 1; i < data.length; i++) {
          if (data[i] > most) {
            most = data[i];
            peak = i;
          }
        }
      }
      write(peakEl.current, peak < 0 ? "--" : String(peak).padStart(3, "0"));
      write(timeEl.current, clock((performance.now() - started) / 1000));
    };
    update();
    const timer = window.setInterval(update, 120);
    return () => window.clearInterval(timer);
  }, [level, spectrum]);

  return (
    <div className="hud-callouts" aria-hidden="true">
      <p className="is-tl">
        <span>Level</span>
        <b ref={levelEl} />
      </p>
      <p className="is-tr">
        <span>Peak band</span>
        <b ref={peakEl} />
      </p>
      <p className="is-bl">
        <span>Link</span>
        <b>{link}</b>
      </p>
      <p className="is-br">
        <span>Session</span>
        <b ref={timeEl} />
      </p>
    </div>
  );
}

export function Wires() {
  return (
    <>
      <span className="hud-wire is-l" aria-hidden="true" />
      <span className="hud-wire is-r" aria-hidden="true" />
    </>
  );
}

export function Tapes() {
  return (
    <>
      <span className="hud-tape is-l" aria-hidden="true">
        <i />
        <b />
      </span>
      <span className="hud-tape is-r" aria-hidden="true">
        <i />
        <b />
      </span>
    </>
  );
}

export function Equalizer() {
  return (
    <span className="hud-eq" aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}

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

    const frame = (now: number) => {
      owed += Math.min(0.1, (now - last) / 1000);
      last = now;
      while (owed >= RATE) {
        owed -= RATE;
        history[head] = level.current;
        head = (head + 1) % SAMPLES;
        taken++;
      }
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
