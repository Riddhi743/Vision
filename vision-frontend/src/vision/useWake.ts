import { useEffect, useRef, useState } from "react";
import type { Heard } from "./useVoice";

/*
 * useWake: listens in the background for "Hey Vision".
 *
 * The microphone stays open and is measured for loudness. Each time someone
 * speaks and then pauses, that stretch of audio is sent to the backend, where
 * the local speech model checks whether it starts with "Hey Vision". Nothing
 * is sent while the room is quiet, and nothing leaves the computer.
 *
 * The answer is one of:
 *   - not the phrase: ignored;
 *   - only the phrase ("Hey Vision"): onWake() and the console starts listening;
 *   - the phrase and a request in one breath ("Hey Vision, what time is it"):
 *     onWake(heard) with the request, already transcribed.
 *
 * To answer quickly the check does not wait for the pause to be long enough to be
 * sure the speaker has finished: it starts after a quarter of a second of silence,
 * and its answer is used only if the silence then lasts. If they carry on speaking
 * it is thrown away.
 *
 * The recorder runs all the time so the first word is never cut off; while the
 * room is quiet it is restarted every few seconds and the old audio thrown away.
 *
 * Pause it (paused = true) whenever the console is listening, working or
 * speaking, so it frees the microphone and never hears the console's own voice.
 */

export type WakeState = "off" | "on" | "blocked" | "no-mic" | "offline" | "unsupported";

const TICK = 50; // ms between loudness checks
const QUIET_END = 650; // ms of silence that ends an utterance
const EARLY = 250; // ms of silence after which the check starts, before the end is certain
const MIN_SPEECH = 200; // ms of sound needed before it is worth checking
const LONGEST = 15000; // ms; a longer stretch is cut and checked as it is
const ROTATE = 4000; // ms; how often the recorder restarts while nobody speaks

async function check(
  url: string,
  audio: Blob,
  lang: string,
): Promise<{ wake: boolean; heard: Heard | null; said?: string } | null> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 15000);
  try {
    const form = new FormData();
    form.append("file", audio, "wake.webm");
    if (lang) form.append("language", lang);
    const res = await fetch(url, { method: "POST", body: form, signal: controller.signal });
    if (!res.ok) return null;
    return (await res.json()) as { wake: boolean; heard: Heard | null; said?: string };
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

export function useWake(
  enabled: boolean,
  paused: boolean,
  onWake: (heard?: Heard) => void,
  /** Language the user chose to speak in, e.g. "hi-IN"; empty to let the backend detect it. */
  lang = "",
  /** For showing that it is alive: the loudness (0..1) about 20 times a second, and what
      was heard whenever speech turned out not to be the phrase. */
  show: { onLevel?: (level: number) => void; onOther?: (said: string) => void } = {},
  url = "/api/wake",
): WakeState {
  const [problem, setProblem] = useState<"blocked" | "no-mic" | "offline" | null>(null);
  const [supported] = useState(
    () => typeof MediaRecorder !== "undefined" && typeof navigator !== "undefined" && !!navigator.mediaDevices,
  );
  const wake = useRef(onWake);
  const langRef = useRef(lang);
  const showRef = useRef(show);
  useEffect(() => {
    wake.current = onWake;
    langRef.current = lang;
    showRef.current = show;
  });

  useEffect(() => {
    if (!enabled || paused || !supported) return;

    let closed = false;
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let recorder: MediaRecorder | null = null;
    let timer = 0;
    let checking = false;

    type Out = { wake: boolean; heard: Heard | null; said?: string } | null;
    /* A check started early, during a pause. `final` is set once the pause has lasted. */
    type Guess = { done: boolean; out: Out; final: boolean };
    let guess: Guess | null = null;
    let chunks: Blob[] = [];
    let onData: (() => void) | null = null;

    const deliver = (out: Out) => {
      if (closed) return;
      setProblem(out ? null : "offline");
      if (out?.wake) wake.current(out.heard ?? undefined);
      else if (out?.said) showRef.current.onOther?.(out.said);
    };
    /* A finished utterance that arrived while another check was running. It is checked
       next, never dropped; a newer one replaces it. */
    let waiting: Blob | null = null;
    const send = (audio: Blob, into: Guess | null) => {
      checking = true;
      void check(url, audio, langRef.current).then((out) => {
        checking = false;
        if (waiting && !closed) {
          const next = waiting;
          waiting = null;
          send(next, null);
        }
        if (!into) deliver(out);
        else {
          into.done = true;
          into.out = out;
          if (into.final) deliver(out);
        }
      });
    };

    /* Start a fresh recording. `keep` decides, when it stops, whether it is checked. */
    const record = () => {
      if (closed || !stream) return;
      const mine: Blob[] = [];
      chunks = mine;
      const r = new MediaRecorder(stream);
      r.ondataavailable = (e) => {
        if (e.data.size) mine.push(e.data);
        if (recorder === r && onData) {
          const run = onData;
          onData = null;
          run();
        }
      };
      r.onstop = () => {
        if (closed || !(r as unknown as { keep?: boolean }).keep) return;
        const audio = new Blob(mine, { type: r.mimeType || "audio/webm" });
        if (checking) waiting = audio;
        else send(audio, null);
      };
      r.start();
      recorder = r;
    };
    const cut = (keep: boolean) => {
      const r = recorder;
      recorder = null;
      onData = null;
      if (r && r.state !== "inactive") {
        (r as unknown as { keep?: boolean }).keep = keep;
        r.stop();
      }
      record();
    };
    /* Check what has been said so far, while the recording carries on. */
    const early = () => {
      const r = recorder;
      if (!r || r.state !== "recording" || checking) return;
      const mine = chunks;
      const g: Guess = { done: false, out: null, final: false };
      guess = g;
      onData = () => {
        if (guess === g && !checking) send(new Blob(mine, { type: r.mimeType || "audio/webm" }), g);
        else if (guess === g) guess = null;
      };
      r.requestData();
    };

    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (err) {
        if (!closed) setProblem(err instanceof DOMException && err.name === "NotFoundError" ? "no-mic" : "blocked");
        return;
      }
      if (closed) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      setProblem(null);

      const Ctx =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      ctx = new Ctx();
      void ctx.resume().catch(() => undefined);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const wave = new Uint8Array(analyser.fftSize);

      record();
      let started = performance.now(); // when the current recording began
      let floor = 0.02; // the room's own noise, tracked slowly
      let voice = 0; // loudness smoothed over about a fifth of a second
      let speaking = false;
      let spokeFor = 0;
      let lastLoud = 0;
      let last = performance.now();

      timer = window.setInterval(() => {
        const now = performance.now();
        const step = Math.min(now - last, 1000);
        last = now;
        analyser.getByteTimeDomainData(wave);
        let sum = 0;
        for (let i = 0; i < wave.length; i++) {
          const v = (wave[i] - 128) / 128;
          sum += v * v;
        }
        const level = Math.min(1, Math.sqrt(sum / wave.length) * 4);
        showRef.current.onLevel?.(level);
        // The floor falls quickly to a quieter level and creeps up slowly, so a fan
        // or traffic becomes the floor but a voice does not. Exact zero means the
        // microphone has not started yet, not a silent room.
        if (level > 0) floor = level < floor ? floor + (level - floor) * 0.2 : floor + (level - floor) * 0.002;
        // A quiet laptop microphone gives a soft voice only a little above the room, so the
        // bar is low and judged on a short average, not on a single spike.
        voice += (level - voice) * 0.4;
        const loud = voice > Math.max(0.035, floor * 2.2);

        if (loud) {
          speaking = true;
          spokeFor += step;
          lastLoud = now;
          guess = null; // they carried on: whatever was checked early is out of date
        }
        if (speaking) {
          const quiet = now - lastLoud;
          if (!guess && quiet > EARLY && quiet <= QUIET_END && spokeFor >= MIN_SPEECH) early();
          const done = quiet > QUIET_END || now - started > LONGEST;
          if (!done) return;
          const g = guess as Guess | null;
          guess = null;
          if (g && quiet > QUIET_END) {
            // The pause lasted, so the early check stands: use it now, or when it arrives.
            g.final = true;
            if (g.done) deliver(g.out);
            cut(false);
          } else {
            cut(spokeFor >= MIN_SPEECH);
          }
        } else if (now - started > ROTATE) {
          cut(false);
        } else {
          return;
        }
        started = now;
        speaking = false;
        spokeFor = 0;
      }, TICK);
    })();

    return () => {
      closed = true;
      window.clearInterval(timer);
      showRef.current.onLevel?.(0);
      if (recorder && recorder.state !== "inactive") recorder.stop();
      stream?.getTracks().forEach((t) => t.stop());
      ctx?.close().catch(() => undefined);
    };
  }, [enabled, paused, supported, url]);

  if (!supported) return "unsupported";
  if (!enabled) return "off";
  return problem ?? "on";
}
