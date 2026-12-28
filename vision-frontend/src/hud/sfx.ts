/*
 * Interface sounds for the console, synthesised in the browser (no audio files).
 *
 *   listen     rising two-note blip when the mic opens
 *   heard      falling blip when the mic closes
 *   startWork  a soft hum plus quiet data chatter while a request runs
 *   reply      three-note chime when the answer arrives
 *   fault      low double buzz
 *   tick       tiny click for buttons
 *
 * Everything is quiet on purpose, and all of it can be switched off with setEnabled(false).
 */

let ctx: AudioContext | null = null;
let out: GainNode | null = null;
let enabled = true;
let faulted = false;
let chatter = 0;
let hum: { amp: GainNode; oscs: OscillatorNode[] } | null = null;

function audio(): AudioContext | null {
  if (!enabled || typeof window === "undefined") return null;
  try {
    if (!ctx) {
      const Ctx =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      ctx = new Ctx();
      out = ctx.createGain();
      out.gain.value = 0.7;
      out.connect(ctx.destination);
    }
    if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
    // Before the first click or key press the browser keeps audio suspended; stay silent then.
    return ctx.state === "running" ? ctx : null;
  } catch {
    return null;
  }
}

interface ToneOptions {
  wave?: OscillatorType;
  gain?: number;
  slideTo?: number;
}

function tone(freq: number, at: number, length: number, { wave = "sine", gain = 0.05, slideTo }: ToneOptions = {}) {
  const ac = audio();
  if (!ac || !out) return;
  const osc = ac.createOscillator();
  const amp = ac.createGain();
  const t = ac.currentTime + at;
  osc.type = wave;
  osc.frequency.setValueAtTime(freq, t);
  if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t + length);
  amp.gain.setValueAtTime(0.0001, t);
  amp.gain.exponentialRampToValueAtTime(gain, t + 0.012);
  amp.gain.exponentialRampToValueAtTime(0.0001, t + length);
  osc.connect(amp);
  amp.connect(out);
  osc.start(t);
  osc.stop(t + length + 0.03);
}

const CHATTER_NOTES = [1319, 1568, 1760, 2093, 2637];

export function stopWork() {
  window.clearInterval(chatter);
  chatter = 0;
  if (hum && ctx) {
    const { amp, oscs } = hum;
    const t = ctx.currentTime;
    amp.gain.cancelScheduledValues(t);
    amp.gain.setTargetAtTime(0.0001, t, 0.08);
    oscs.forEach((osc) => osc.stop(t + 0.5));
  }
  hum = null;
}

export function startWork() {
  stopWork();
  faulted = false;
  const ac = audio();
  if (!ac || !out) return;
  tone(880, 0, 0.06, { gain: 0.04 });
  tone(1175, 0.07, 0.06, { gain: 0.04 });
  tone(1568, 0.14, 0.09, { gain: 0.04 });

  // Hum: two slightly detuned notes that beat slowly against each other.
  const amp = ac.createGain();
  amp.gain.setValueAtTime(0.0001, ac.currentTime);
  amp.gain.setTargetAtTime(0.022, ac.currentTime, 0.4);
  amp.connect(out);
  const oscs = [164.8, 166.1, 247.2].map((freq, i) => {
    const osc = ac.createOscillator();
    osc.type = i === 2 ? "sine" : "triangle";
    osc.frequency.value = freq;
    osc.connect(amp);
    osc.start();
    return osc;
  });
  hum = { amp, oscs };

  chatter = window.setInterval(() => {
    if (Math.random() < 0.4) return;
    const note = CHATTER_NOTES[Math.floor(Math.random() * CHATTER_NOTES.length)];
    tone(note, 0, 0.045, { gain: 0.011, wave: "square" });
  }, 120);
}

export function listen() {
  tone(660, 0, 0.07, { gain: 0.05 });
  tone(990, 0.07, 0.09, { gain: 0.05 });
}

export function heard() {
  tone(990, 0, 0.06, { gain: 0.04 });
  tone(660, 0.06, 0.09, { gain: 0.04 });
}

export function reply() {
  if (faulted) return;
  tone(784, 0, 0.22, { wave: "triangle", gain: 0.05 });
  tone(1175, 0.09, 0.24, { wave: "triangle", gain: 0.05 });
  tone(1568, 0.18, 0.42, { wave: "triangle", gain: 0.045 });
  tone(3136, 0.18, 0.3, { gain: 0.012 });
}

export function fault() {
  faulted = true;
  tone(196, 0, 0.16, { wave: "sawtooth", gain: 0.035, slideTo: 150 });
  tone(175, 0.2, 0.24, { wave: "sawtooth", gain: 0.035, slideTo: 120 });
}

export function tick() {
  tone(1900, 0, 0.03, { gain: 0.018, slideTo: 1300 });
}

export function setEnabled(on: boolean) {
  enabled = on;
  if (!on) stopWork();
}
