import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { CSSProperties, FormEvent } from "react";
import { AGENTS, pickAgent } from "./agents";
import type { Agent } from "./agents";
import { sayAloud, stopSpeaking, translateText } from "./speech";
import { useVoice } from "./useVoice";
import type { Heard } from "./useVoice";
import "./vision.css";

type Phase = "idle" | "listening" | "working" | "done";

const GHOST: Record<Phase, string> = {
  idle: "VISION",
  listening: "LISTENING",
  working: "WORKING",
  done: "DONE",
};

const BAR_COUNT = 33;
const BARS = Array.from({ length: BAR_COUNT }, (_, i) => i);

const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

export interface VisionHeroProps {
  /**
   * Send the request to your backend and resolve with the reply text.
   * Leave it out and the page runs in demo mode.
   */
  onCommand?: (text: string, agentId: string) => Promise<string | void>;
  /** Read replies aloud with the browser's built-in voice. Default true. */
  speak?: boolean;
  /** Speech language, e.g. "en-IN". Defaults to the browser language. */
  lang?: string;
  /** Where the "Explore" link goes. */
  exploreHref?: string;
}

/** Lets the rest of the page start a request, e.g. from a "Try it" button. */
export interface VisionHeroHandle {
  run: (text: string) => void;
}

const VisionHero = forwardRef<VisionHeroHandle, VisionHeroProps>(function VisionHero(
  { onCommand, speak = true, lang, exploreHref = "#agents" },
  ref,
) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [query, setQuery] = useState("");
  const [reply, setReply] = useState("");
  const [step, setStep] = useState(0);
  const [taskAgent, setTaskAgent] = useState<Agent | null>(null);
  const [note, setNote] = useState("");
  const [typing, setTyping] = useState(false);
  const [draft, setDraft] = useState("");
  // Phones and tablets have no Space key, so the button label changes.
  const [touch] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches,
  );

  const rootRef = useRef<HTMLDivElement>(null);
  const barRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const runId = useRef(0);
  const phaseRef = useRef<Phase>("idle");
  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  /* Runs every animation frame while the mic is open. No React re-render. */
  const onFrame = useCallback((level: number, spectrum: Uint8Array) => {
    rootRef.current?.style.setProperty("--level", level.toFixed(3));
    const mid = (BAR_COUNT - 1) / 2;
    barRefs.current.forEach((bar, i) => {
      if (!bar) return;
      const bin = Math.round(Math.abs(i - mid)) * 2 + 2;
      const v = spectrum.length ? spectrum[bin] / 255 : 0;
      bar.style.transform = `scaleY(${Math.max(0.08, v).toFixed(3)})`;
    });
  }, []);

  const run = useCallback(
    async (text: string, heard?: Heard) => {
      const id = ++runId.current;
      // Agents work in English; `text` stays in the language it was spoken in.
      const english = heard?.english || text;
      const agent = pickAgent(english);
      setQuery(text);
      setTaskAgent(agent);
      setReply("");
      setNote("");
      setTyping(false);
      setStep(0);
      setPhase("working");

      await wait(800);
      if (id !== runId.current) return;
      setStep(1);

      let answer: string | void;
      try {
        [answer] = await Promise.all([onCommand?.(english, agent?.id ?? "orchestrator"), wait(1500)]);
      } catch {
        answer = "That did not go through. Check the backend and try again.";
      }
      if (id !== runId.current) return;
      setStep(2);

      await wait(900);
      if (id !== runId.current) return;
      const finalReply =
        answer || `Got it. That is a job for the ${agent ? agent.name : "orchestrator"} agent.`;
      // Answer in the language the request was spoken in.
      const language = heard?.language ?? "en";
      const shown = language === "en" ? finalReply : await translateText(finalReply, language);
      if (id !== runId.current) return;
      setReply(shown);
      setPhase("done");
      if (speak) void sayAloud(shown, language);
    },
    [onCommand, speak],
  );

  useImperativeHandle(ref, () => ({ run: (text: string) => void run(text) }), [run]);

  const onFinal = useCallback(
    (text: string, heard?: Heard) => {
      if (text) {
        void run(text, heard);
        return;
      }
      setPhase("idle");
      setNote((current) => current || "I did not catch that. Hold and try again, or type your request.");
    },
    [run],
  );

  const voice = useVoice({ lang, onFrame, onFinal });
  const { start, stop, error } = voice;

  const begin = useCallback(() => {
    if (phaseRef.current === "working" || phaseRef.current === "listening") return;
    stopSpeaking();
    runId.current++;
    setNote("");
    setPhase("listening");
    void start();
  }, [start]);

  const end = useCallback(() => {
    if (phaseRef.current !== "listening") return;
    stop();
  }, [stop]);

  const reset = useCallback(() => {
    runId.current++;
    stopSpeaking();
    stop();
    setPhase("idle");
    setNote("");
  }, [stop]);

  useEffect(() => {
    if (!error) return;
    setNote(
      error === "no-mic"
        ? "No microphone found. Type your request instead."
        : "The microphone is blocked for this site. Allow it in the address bar, or type your request.",
    );
    setTyping(true);
    setPhase("idle");
  }, [error]);

  /*
   * Hold Space to talk, Esc to go back to the start.
   * Only while the hero is on screen: further down the page, Space scrolls as usual.
   */
  useEffect(() => {
    const allowed = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return true;
      if (target.closest("input, textarea, select, [contenteditable='true']")) return false;
      if (target.closest("button, a") && !target.closest("[data-talk]")) return false;
      return true;
    };
    const heroOnScreen = () => {
      const rect = rootRef.current?.getBoundingClientRect();
      return !!rect && rect.bottom > window.innerHeight * 0.5;
    };
    const down = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (phaseRef.current !== "idle") reset();
        return;
      }
      if (e.code !== "Space" || !allowed(e.target) || !heroOnScreen()) return;
      e.preventDefault();
      if (!e.repeat) begin();
    };
    const up = (e: KeyboardEvent) => {
      if (e.code !== "Space" || phaseRef.current !== "listening") return;
      e.preventDefault();
      end();
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, [begin, end, reset]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    void run(text);
  };

  const heard = `${voice.finalText} ${voice.interimText}`.trim();
  const liveAgent = phase === "listening" ? pickAgent(heard) : null;
  const activeId = phase === "listening" ? liveAgent?.id : phase === "idle" ? null : taskAgent?.id;
  const ghost = GHOST[phase];
  const agentLabel = taskAgent ? taskAgent.name : "Orchestrator";
  const steps = ["Plan", agentLabel, "Verify"];
  const stepLine = ["Planning the steps", `${agentLabel} agent is on it`, "Checking the result"][step];

  const pill =
    phase === "listening"
      ? voice.transcribing
        ? "Understanding"
        : "Listening"
      : phase === "working"
        ? `Step ${step + 1} of 3`
        : phase === "done"
          ? "Verified"
          : "AI that does the work";

  return (
    <div className="vz" id="top" data-phase={phase} ref={rootRef}>
      <div
        className="vz-ghost"
        aria-hidden="true"
        style={{ fontSize: `${Math.min(30, 150 / ghost.length).toFixed(1)}cqw` }}
      >
        {ghost}
      </div>

      <div className="vz-ring" aria-hidden="true" style={{ "--w": "56cqw", "--k": 0.1 } as CSSProperties} />
      <div className="vz-ring" aria-hidden="true" style={{ "--w": "88cqw", "--k": 0.07 } as CSSProperties} />
      <div className="vz-ring" aria-hidden="true" style={{ "--w": "124cqw", "--k": 0.04 } as CSSProperties} />

      <div className="vz-main">
        <div className="vz-pill">
          {phase === "listening" && <span className="vz-dot" aria-hidden="true" />}
          {pill}
        </div>

        <div className="vz-center" aria-live="polite">
          {phase === "idle" && (
            <>
              <h1 className="vz-h1">
                Say it once.
                <br />
                Watch it get done.
              </h1>
              <p className="vz-sub">
                VISION plans, runs and checks real work across seven specialist agents, on models
                that run on your own machine.
              </p>
            </>
          )}

          {phase === "listening" && (
            <>
              <h1 className="vz-h1 is-small">
                {heard ? (
                  <>
                    {voice.finalText}
                    <span className="vz-dim">{voice.interimText}</span>
                  </>
                ) : (
                  <span className="vz-dim">Go ahead, I am listening</span>
                )}
              </h1>
              <div className="vz-bars" aria-hidden="true">
                {BARS.map((i) => (
                  <span
                    key={i}
                    className="vz-bar"
                    ref={(el) => {
                      barRefs.current[i] = el;
                    }}
                  />
                ))}
              </div>
            </>
          )}

          {phase === "working" && (
            <>
              <p className="vz-mono vz-query">“{query}”</p>
              <h1 className="vz-h1 is-small">{stepLine}</h1>
              <ol className="vz-steps">
                {steps.map((label, i) => (
                  <li
                    key={label + i}
                    className={`vz-mono ${i < step ? "is-done" : i === step ? "is-now" : ""}`}
                  >
                    {label}
                  </li>
                ))}
              </ol>
            </>
          )}

          {phase === "done" && (
            <>
              <p className="vz-mono vz-query">“{query}”</p>
              <h1 className="vz-h1 is-small">{reply}</h1>
              {!onCommand && (
                <p className="vz-mono vz-query">Demo mode · connect onCommand to your backend</p>
              )}
            </>
          )}

          <div className="vz-cta">
            <button
              type="button"
              className="vz-talk"
              data-talk
              disabled={phase === "working"}
              aria-pressed={phase === "listening"}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                begin();
              }}
              onPointerUp={end}
              onPointerCancel={end}
              onContextMenu={(e) => e.preventDefault()}
            >
              <svg
                aria-hidden="true"
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              >
                <rect x="9" y="3" width="6" height="11" rx="3" />
                <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
              </svg>
              {phase === "listening"
                ? "Release to send"
                : phase === "working"
                  ? "Working"
                  : phase === "done"
                    ? touch
                      ? "Hold to ask again"
                      : "Hold Space to ask again"
                    : touch
                      ? "Hold to talk"
                      : "Hold Space to talk"}
            </button>
            {(phase === "idle" || phase === "done") && !typing && (
              <button type="button" className="vz-link" onClick={() => setTyping(true)}>
                or type a request
              </button>
            )}
          </div>

          {typing && phase !== "listening" && phase !== "working" && (
            <form className="vz-form" onSubmit={submit}>
              <label className="vz-sr" htmlFor="vz-input">
                Type a request
              </label>
              <input
                id="vz-input"
                className="vz-input"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder="Ask VISION to do something"
                autoComplete="off"
                autoFocus
              />
              <button type="submit" className="vz-send">
                Send
              </button>
            </form>
          )}

          {note && <p className="vz-note">{note}</p>}
        </div>
      </div>

      <div className="vz-tiles">
        {AGENTS.map((agent, i) => (
          <button
            key={agent.id}
            type="button"
            className={`vz-tile ${
              activeId === agent.id ? "is-on" : phase !== "idle" ? "is-off" : ""
            }`}
            style={
              {
                "--c": agent.color,
                "--tile-ink": agent.ink,
                "--d": `${-i * 0.9}s`,
                left: agent.pos.left,
                right: agent.pos.right,
                top: agent.pos.top,
              } as CSSProperties
            }
            title={`Try: ${agent.sample}`}
            disabled={phase === "working" || phase === "listening"}
            onClick={() => void run(agent.sample)}
          >
            <span>{agent.name}</span>
            <span className="vz-mono">{agent.tech}</span>
          </button>
        ))}
      </div>

      <a className="vz-explore" href={exploreHref}>
        Explore ↓
      </a>
    </div>
  );
});

export default VisionHero;