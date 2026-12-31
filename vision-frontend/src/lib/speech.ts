/* Browser side of VISION's voice: playing replies and translating them.
   Both fall back quietly, so the page still works when the speech models are not running. */

export interface SayOptions {
  /** Called about 60 times a second with the loudness (0..1) of the voice and, when it can be
   *  measured, its frequency content. Called once more with 0 when the voice stops. */
  onLevel?: (level: number, spectrum?: Uint8Array) => void;
  /** Called once when the voice finishes or is stopped. */
  onEnd?: () => void;
}

/* The browser's own voices, used when the backend voice is off or unavailable. */
const LOCALES: Record<string, string> = {
  hi: "hi-IN", bn: "bn-IN", ta: "ta-IN", te: "te-IN", mr: "mr-IN", gu: "gu-IN",
  kn: "kn-IN", ml: "ml-IN", pa: "pa-IN", ur: "ur-IN", ne: "ne-NP",
};
if (typeof window !== "undefined" && "speechSynthesis" in window) {
  window.speechSynthesis.getVoices(); // Chrome loads its voice list on the first ask
}

/** The installed voice that best fits a language code such as "hi" or "en". */
function pickVoice(language: string): SpeechSynthesisVoice | null {
  const voices = window.speechSynthesis.getVoices();
  const code = language.toLowerCase().split(/[-_]/)[0];
  const fits = voices.filter((v) => v.lang.toLowerCase().replace("_", "-").startsWith(code));
  const locale = (LOCALES[code] ?? "").toLowerCase();
  return (
    fits.find((v) => v.default) ??
    fits.find((v) => v.lang.toLowerCase().replace("_", "-") === locale) ??
    fits[0] ??
    null
  );
}

let playing: HTMLAudioElement | null = null;
let finishCurrent: (() => void) | null = null;
let audioContext: AudioContext | null = null;

/** Stop whatever VISION is saying right now. */
export function stopSpeaking() {
  if (playing) {
    playing.pause();
    playing = null;
  }
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  finishCurrent?.();
}

/* Measure the loudness of an audio element while it plays. Returns a stop function. */
async function watchLevel(
  audio: HTMLAudioElement,
  onLevel: (level: number, spectrum?: Uint8Array) => void,
) {
  try {
    const Ctx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    audioContext ??= new Ctx();
    await audioContext.resume().catch(() => undefined);
    if (audioContext.state !== "running") return null; // browser has not allowed audio yet
    const source = audioContext.createMediaElementSource(audio);
    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 256;
    source.connect(analyser);
    analyser.connect(audioContext.destination);
    const wave = new Uint8Array(analyser.fftSize);
    const spectrum = new Uint8Array(analyser.frequencyBinCount);
    let raf = 0;
    const tick = () => {
      analyser.getByteTimeDomainData(wave);
      analyser.getByteFrequencyData(spectrum);
      let sum = 0;
      for (let i = 0; i < wave.length; i++) {
        const v = (wave[i] - 128) / 128;
        sum += v * v;
      }
      onLevel(Math.min(1, Math.sqrt(sum / wave.length) * 3.5), spectrum);
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  } catch {
    return null;
  }
}

/** Say text aloud with the backend voice. Falls back to the browser's built-in voice. */
export async function sayAloud(text: string, language = "en", options: SayOptions = {}) {
  stopSpeaking();

  let done = false;
  let stopMeter: (() => void) | null = null;
  let pulse = 0;
  let safety = 0;
  const finish = () => {
    if (done) return;
    done = true;
    stopMeter?.();
    window.clearInterval(pulse);
    window.clearTimeout(safety);
    if (finishCurrent === finish) finishCurrent = null;
    options.onLevel?.(0);
    options.onEnd?.();
  };
  finishCurrent = finish;

  try {
    const res = await fetch("/api/speak", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, language }),
    });
    if (!res.ok) throw new Error("no voice");
    const blob = await res.blob();
    if (done) return; // stopped while the audio was being made
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    audio.onended = () => {
      URL.revokeObjectURL(url);
      if (playing === audio) playing = null;
      finish();
    };
    playing = audio;
    if (options.onLevel) stopMeter = await watchLevel(audio, options.onLevel);
    if (done) return;
    await audio.play();
  } catch {
    if (done) return;
    playing = null;
    if (!("speechSynthesis" in window)) {
      finish();
      return;
    }
    const utterance = new SpeechSynthesisUtterance(text);
    const voice = pickVoice(language);
    utterance.voice = voice;
    utterance.lang = voice?.lang ?? LOCALES[language] ?? language;
    utterance.volume = 1;
    utterance.onend = finish;
    utterance.onerror = finish;
    if (options.onLevel) {
      // The browser voice cannot be measured, so the level follows a gentle rhythm instead.
      let t = 0;
      pulse = window.setInterval(() => {
        t += 0.06;
        options.onLevel?.(0.3 + 0.2 * Math.sin(t * 9) * Math.sin(t * 2.3));
      }, 60);
    }
    // Some browsers never report the end of speech; do not leave the page waiting.
    safety = window.setTimeout(finish, 4000 + text.length * 90);
    window.speechSynthesis.speak(utterance);
  }
}

/** Translate text with the backend. Returns the original text if translation is unavailable. */
export async function translateText(text: string, target: string, source = "en") {
  if (!text.trim() || target === source) return text;
  try {
    const res = await fetch("/api/translate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, target, source }),
    });
    if (!res.ok) return text;
    const data = (await res.json()) as { text?: string };
    return data.text?.trim() || text;
  } catch {
    return text;
  }
}