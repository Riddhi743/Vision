import { useCallback, useEffect, useRef, useState } from "react";

/*
 * useVoice: hold-to-talk voice input.
 *
 * Three things run while the key is held:
 *   1. A mic meter (Web Audio). Calls onFrame every animation frame with a
 *      0..1 loudness level and the spectrum, so visuals react without
 *      re-rendering React.
 *   2. A recording of the audio. On release it is sent to the backend speech
 *      model (Whisper), which returns the words in the spoken language plus
 *      an English version for the agents.
 *   3. The browser's own recognition (Chrome, Edge, Safari), used only for
 *      the live preview while speaking and as a fallback when the backend
 *      speech model is not running.
 */

interface SRAlternative {
  transcript: string;
}
interface SRResult {
  readonly isFinal: boolean;
  readonly [index: number]: SRAlternative;
}
interface SREvent {
  readonly resultIndex: number;
  readonly results: ArrayLike<SRResult>;
}
export interface SRInstance {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: SREvent) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type SRConstructor = new () => SRInstance;

export function getRecognizer(): SRConstructor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: SRConstructor;
    webkitSpeechRecognition?: SRConstructor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export type VoiceError = "mic-blocked" | "no-mic";

/** What the backend speech model heard. */
export interface Heard {
  /** The words in the language they were spoken in. */
  text: string;
  /** The same request in English, for the agents. */
  english: string;
  /** Code of the spoken language, e.g. "hi". */
  language: string;
}

export interface UseVoiceOptions {
  /** Language for the live preview, e.g. "hi-IN". Defaults to the browser language. */
  lang?: string;
  /** Language the user chose to speak in, e.g. "hi-IN". Leave unset to let the backend detect it. */
  serverLang?: string;
  /** Backend speech-to-text endpoint. Pass null to use only the browser's recognition. */
  transcribeUrl?: string | null;
  /** Called every animation frame while listening, and once with (0, empty) on stop. */
  onFrame?: (level: number, spectrum: Uint8Array) => void;
  /** Called once per session after release. `heard` is set when the backend transcribed it. */
  onFinal?: (text: string, heard?: Heard) => void;
}

const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

async function transcribeOnServer(url: string, audio: Blob, lang?: string): Promise<Heard | null> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 20000);
  try {
    const form = new FormData();
    form.append("file", audio, "speech.webm");
    if (lang) form.append("language", lang); // the chosen language: the model need not work it out
    const res = await fetch(url, { method: "POST", body: form, signal: controller.signal });
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<Heard>;
    if (typeof data.text !== "string") return null;
    return {
      text: data.text,
      english: data.english || data.text,
      language: data.language || "en",
    };
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

export function useVoice(options: UseVoiceOptions = {}) {
  const [listening, setListening] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [finalText, setFinalText] = useState("");
  const [interimText, setInterimText] = useState("");
  const [error, setError] = useState<VoiceError | null>(null);
  const [speechSupported] = useState(() => getRecognizer() !== null);

  const opts = useRef(options);
  useEffect(() => {
    opts.current = options;
  });

  const wanted = useRef(false);
  const delivered = useRef(true);
  const alive = useRef(true);
  const finalRef = useRef("");
  const interimRef = useRef("");
  const recRef = useRef<SRInstance | null>(null);
  const browserDone = useRef<() => void>(() => undefined);
  const browserEnded = useRef<Promise<void>>(Promise.resolve());
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef(0);

  const stopMeter = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    ctxRef.current?.close().catch(() => undefined);
    ctxRef.current = null;
    opts.current.onFrame?.(0, new Uint8Array(0));
  }, []);

  /* Runs once per session: prefer the backend model, fall back to the browser's words. */
  const finish = useCallback(async (audio: Blob | null) => {
    if (delivered.current) return;
    delivered.current = true;
    setListening(false);

    const url = opts.current.transcribeUrl === undefined ? "/api/transcribe" : opts.current.transcribeUrl;
    let heard: Heard | null = null;
    if (audio && audio.size > 2000 && url) {
      setTranscribing(true);
      heard = await transcribeOnServer(url, audio, opts.current.serverLang);
      if (!alive.current) return;
      setTranscribing(false);
    }
    if (heard) {
      setFinalText(heard.text);
      setInterimText("");
      opts.current.onFinal?.(heard.text, heard.text ? heard : undefined);
      return;
    }
    // Backend unavailable: give the browser a moment to finish its last words.
    await Promise.race([browserEnded.current, wait(1500)]);
    if (!alive.current) return;
    const text = `${finalRef.current} ${interimRef.current}`.replace(/\s+/g, " ").trim();
    opts.current.onFinal?.(text);
  }, []);

  const start = useCallback(async () => {
    if (wanted.current) return;
    wanted.current = true;
    delivered.current = false;
    finalRef.current = "";
    interimRef.current = "";
    chunksRef.current = [];
    setFinalText("");
    setInterimText("");
    setError(null);
    setListening(true);

    // 1. Live preview from the browser
    browserEnded.current = Promise.resolve();
    const Recognizer = getRecognizer();
    if (Recognizer) {
      const rec = new Recognizer();
      let blocked = false;
      browserEnded.current = new Promise<void>((resolve) => {
        browserDone.current = resolve;
      });
      rec.lang = opts.current.lang ?? navigator.language ?? "en-US";
      rec.continuous = true;
      rec.interimResults = true;
      rec.onresult = (e) => {
        let interim = "";
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const result = e.results[i];
          if (result.isFinal) finalRef.current += result[0].transcript;
          else interim += result[0].transcript;
        }
        interimRef.current = interim;
        setFinalText(finalRef.current);
        setInterimText(interim);
      };
      rec.onerror = (e) => {
        if (e.error === "not-allowed" || e.error === "service-not-allowed") blocked = true;
      };
      rec.onend = () => {
        // Chrome ends a session after a pause. Keep going while the key is held.
        if (wanted.current && !blocked) {
          try {
            rec.start();
            return;
          } catch {
            /* fall through */
          }
        }
        recRef.current = null;
        browserDone.current();
      };
      recRef.current = rec;
      try {
        rec.start();
      } catch {
        recRef.current = null;
        browserDone.current();
      }
    }

    // 2. Mic meter and recording
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!wanted.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current = stream;

      if (typeof MediaRecorder !== "undefined") {
        try {
          const recorder = new MediaRecorder(stream);
          recorder.ondataavailable = (e) => {
            if (e.data.size) chunksRef.current.push(e.data);
          };
          recorder.start();
          recorderRef.current = recorder;
        } catch {
          recorderRef.current = null;
        }
      }

      const Ctx =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new Ctx();
      // Started by the wake word there is no click behind it, and the browser may hold it paused.
      void ctx.resume().catch(() => undefined);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.75;
      ctx.createMediaStreamSource(stream).connect(analyser);
      ctxRef.current = ctx;

      const wave = new Uint8Array(analyser.fftSize);
      const spectrum = new Uint8Array(analyser.frequencyBinCount);
      let level = 0;
      const tick = () => {
        analyser.getByteTimeDomainData(wave);
        analyser.getByteFrequencyData(spectrum);
        let sum = 0;
        for (let i = 0; i < wave.length; i++) {
          const v = (wave[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.min(1, Math.sqrt(sum / wave.length) * 4);
        level += (rms - level) * 0.25;
        opts.current.onFrame?.(level, spectrum);
        rafRef.current = requestAnimationFrame(tick);
      };
      tick();
    } catch (err) {
      const missing = err instanceof DOMException && err.name === "NotFoundError";
      setError(missing ? "no-mic" : "mic-blocked");
      wanted.current = false;
      recRef.current?.abort();
      stopMeter();
      void finish(null);
    }
  }, [finish, stopMeter]);

  const stop = useCallback(() => {
    if (!wanted.current) return;
    wanted.current = false;
    recRef.current?.stop();

    const recorder = recorderRef.current;
    recorderRef.current = null;
    if (recorder && recorder.state !== "inactive") {
      recorder.onstop = () => {
        const audio = new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" });
        stopMeter();
        void finish(audio);
      };
      recorder.stop();
    } else {
      stopMeter();
      void finish(null);
    }
  }, [finish, stopMeter]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      wanted.current = false;
      delivered.current = true;
      recRef.current?.abort();
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== "inactive") recorder.stop();
      stopMeter();
    };
  }, [stopMeter]);

  return { listening, transcribing, finalText, interimText, error, speechSupported, start, stop };
}