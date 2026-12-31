/* Watching work while it happens: the page a builder is writing, shown as it grows.

   useLive reads what a running request has done so far (the backend's live.py).
   LiveFrame shows a page that is still being written. CodeView shows its code. */
import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { getJson } from "../lib/api";

export interface LiveState {
  /** What is happening, in a few plain words. */
  stage: string;
  /** 0..100 when the length of the job is known. */
  percent: number | null;
  /** "write": a whole page is being written. "edit": changes are being made to one. */
  mode: "write" | "edit" | null;
  /** The model's reply so far. */
  code: string;
  /** Goes up when the reply starts again from nothing. */
  run: number;
  /** "edit" mode: the page with the changes made so far. */
  html: string | null;
  htmlSeq: number;
  /** Things finished so far. */
  steps: string[];
}

interface LiveReply extends Omit<LiveState, "htmlSeq"> {
  restart: boolean;
  html_seq: number;
}

const NOTHING: LiveState = { stage: "", percent: null, mode: null, code: "", run: -1, html: null, htmlSeq: 0, steps: [] };
const EVERY = 250; // ms between looks

/** Follow the request that was sent with this live id. Null stops following. */
export function useLive(id: string | null): LiveState {
  const [state, setState] = useState<LiveState>(NOTHING);
  useEffect(() => {
    setState(NOTHING);
    if (!id) return;
    let stopped = false;
    let timer = 0;
    let have = NOTHING;
    const look = async () => {
      try {
        // only what is new comes back: the reply from where we are, the page if it changed
        const r = await getJson<LiveReply>(`/api/live/${id}?run=${have.run}&at=${have.code.length}&page=${have.htmlSeq}`);
        if (stopped) return;
        const next: LiveState = {
          stage: r.stage,
          percent: r.percent,
          mode: r.mode,
          code: r.restart ? r.code : have.code + r.code,
          run: r.run,
          html: r.html ?? have.html,
          htmlSeq: r.html_seq,
          steps: r.steps,
        };
        const same =
          next.stage === have.stage &&
          next.percent === have.percent &&
          next.code.length === have.code.length &&
          next.run === have.run &&
          next.htmlSeq === have.htmlSeq &&
          next.steps.length === have.steps.length;
        have = next;
        if (!same) setState(next);
      } catch {
        /* the backend is busy or away; try again */
      }
      if (!stopped) timer = window.setTimeout(look, EVERY);
    };
    void look();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [id]);
  return state;
}

/** The page inside a model's reply so far: everything from its first tag on. */
export function pageIn(code: string): string {
  const start = code.search(/<!doctype|<html/i);
  return start < 0 ? "" : code.slice(start);
}

/** Which part of the page is being written, from how far the code has got. */
export function writingWhat(html: string): string {
  if (!html) return "Getting started";
  const lower = html.toLowerCase();
  if (lower.lastIndexOf("<script") > lower.lastIndexOf("</script")) return "Adding the interactions";
  if (lower.lastIndexOf("<style") > lower.lastIndexOf("</style")) return "Writing the styles";
  if (lower.includes("<body")) return "Building the sections";
  return "Setting up the page";
}

/* The page that sits in the frame and takes the real page in pieces. It writes each piece
   into itself as it arrives, the way a browser reads a page off a slow connection, so the
   preview grows without reloading. Pieces are only accepted from the window that holds the
   frame. document.open() clears the listener, so it is put back each time. */
const SHELL = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>html{background:#fff}</style></head><body><script>
(function () {
  var open = false;
  function take(e) {
    var m = e.data;
    if (e.source !== parent || !m || m.vision !== 1) return;
    if (m.reset || !open) {
      var y = open && m.keep ? window.scrollY : 0;
      if (open) document.close();
      document.open();
      window.removeEventListener("message", take);
      window.addEventListener("message", take);
      open = true;
      document.write(m.html);
      if (m.keep) setTimeout(function () { window.scrollTo(0, y); }, 0);
    } else {
      document.write(m.html);
    }
    if (m.follow && document.documentElement)
      window.scrollTo(0, document.documentElement.scrollHeight);
  }
  window.addEventListener("message", take);
  parent.postMessage({ visionFrame: 1 }, "*");
})();
<\/script></body></html>`;

interface Piece {
  vision: 1;
  html: string;
  reset?: boolean;
  keep?: boolean;
  follow?: boolean;
}

/** A preview that fills in while the page is being made. `base` is the page as it was
    before this request, shown until the first change arrives. */
export function LiveFrame({ live, base, title }: { live: LiveState; base: string | null; title: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const ready = useRef(false);
  const waiting = useRef<Piece[]>([]);
  /* what the frame has been given: which reply and how much of it, or which page */
  const given = useRef({ run: -2, length: 0, seq: -1, base: false });

  const send = (piece: Piece) => {
    const target = frame.current?.contentWindow;
    // The frame is sandboxed without an origin of its own, so "*" is the only address it has.
    if (ready.current && target) target.postMessage(piece, "*");
    else waiting.current.push(piece);
  };

  useEffect(() => {
    const hear = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || e.data?.visionFrame !== 1) return;
      ready.current = true;
      const target = frame.current?.contentWindow;
      waiting.current.splice(0).forEach((piece) => target?.postMessage(piece, "*"));
    };
    window.addEventListener("message", hear);
    return () => window.removeEventListener("message", hear);
  }, []);

  useEffect(() => {
    const g = given.current;
    if (live.mode === "write") {
      const html = pageIn(live.code);
      if (!html) return;
      if (g.run !== live.run || html.length < g.length) {
        send({ vision: 1, reset: true, html, follow: true });
      } else if (html.length > g.length) {
        send({ vision: 1, html: html.slice(g.length), follow: true });
      }
      given.current = { ...g, run: live.run, length: html.length };
    } else if (live.html && live.htmlSeq !== g.seq) {
      send({ vision: 1, reset: true, html: live.html, keep: true });
      given.current = { ...g, seq: live.htmlSeq, base: true };
    } else if (base && !g.base && g.run === -2) {
      send({ vision: 1, reset: true, html: base });
      given.current = { ...g, base: true };
    }
  }, [live.mode, live.code, live.run, live.html, live.htmlSeq, base]);

  /* sandbox without allow-same-origin: scripts in the page cannot touch this app */
  return <iframe ref={frame} className="hud-frame" title={title} sandbox="allow-scripts" srcDoc={SHELL} />;
}

const SHOWN = 200_000; // characters of code drawn at once; more than this slows the page

/** Code that may still be growing. While it grows the view stays at the newest line. */
export function CodeView({ code, growing }: { code: string; growing: boolean }) {
  const box = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (growing && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [code, growing]);
  const long = code.length > SHOWN;
  const shown = !long ? code : growing ? code.slice(-SHOWN) : code.slice(0, SHOWN);
  return (
    <pre ref={box} className={`deck-code${growing ? " is-growing" : ""}`} tabIndex={0} aria-label="Code of the page">
      {shown}
      {long && !growing && `\n\n… ${Math.round((code.length - SHOWN) / 1000)} KB more not shown here. Use "Open in new tab" to see the whole page.`}
      {growing && <i aria-hidden="true" />}
    </pre>
  );
}

/* ---------------------------------------------------------------------------
   The preview panel. It opens down the right-hand side of the window, beside
   everything else. The page is shown on a screen of a real size (laptop, tablet
   or phone), scaled down to fit the panel with black above and below, so the
   whole screen is in view and the page scrolls inside it. The panel's width can
   be dragged, and it can fill the monitor. Choices are remembered.
   --------------------------------------------------------------------------- */
const PANEL_KEY = "vision.preview.panel";
const SCREENS = [
  { id: "laptop", name: "Laptop", width: 1366, height: 768 },
  { id: "tablet", name: "Tablet", width: 820, height: 1180 },
  { id: "phone", name: "Phone", width: 390, height: 844 },
] as const;
type ScreenId = (typeof SCREENS)[number]["id"];
const MIN_PANEL = 360;

function savedPanel(): { width: number | null; screen: ScreenId } {
  try {
    const kept = JSON.parse(localStorage.getItem(PANEL_KEY) ?? "{}");
    return {
      width: typeof kept.width === "number" ? kept.width : null,
      screen: SCREENS.some((d) => d.id === kept.screen) ? kept.screen : "laptop",
    };
  } catch {
    return { width: null, screen: "laptop" };
  }
}

export function PreviewPanel({
  children,
  lead,
  status,
  extra,
  plain,
  size,
  onScreen,
  label = "Website preview",
  onClose,
  onWidth,
}: {
  children: ReactNode;
  lead?: ReactNode;
  status?: ReactNode;
  extra?: ReactNode;
  /** Show the content filling the panel as it is (the code), not on a scaled screen. */
  plain?: boolean;
  /** The content has a size of its own (a picture of a real browser or app). */
  size?: { width: number; height: number } | null;
  /** With `size`: the user chose a screen, and the real browser or app is to be made that size. */
  onScreen?: (screen: { width: number; height: number }) => void;
  label?: string;
  onClose: () => void;
  /** Told how wide the panel is, so the rest of the window can make room; 0 when it is gone. */
  onWidth: (px: number) => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [kept, setKept] = useState(savedPanel);
  const [full, setFull] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [picked, setPicked] = useState<ScreenId | null>(null); // the screen asked for, for content with its own size
  const [room, setRoom] = useState({ width: 0, height: 0 }); // space the screen has to fit in
  const [across, setAcross] = useState(() => window.innerWidth);

  useEffect(() => {
    try {
      localStorage.setItem(PANEL_KEY, JSON.stringify(kept));
    } catch {
      /* private mode: the choices just are not remembered */
    }
  }, [kept]);

  useEffect(() => {
    const onResize = () => setAcross(window.innerWidth);
    const onFull = () => setFull(document.fullscreenElement === panel.current);
    window.addEventListener("resize", onResize);
    document.addEventListener("fullscreenchange", onFull);
    return () => {
      window.removeEventListener("resize", onResize);
      document.removeEventListener("fullscreenchange", onFull);
    };
  }, []);

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => setRoom({ width: el.clientWidth, height: el.clientHeight });
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    measure();
    return () => watch.disconnect();
  }, []);

  // Half the window to begin with; never so wide that the rest of the window disappears.
  const most = Math.max(MIN_PANEL, across - 420);
  const width = Math.round(Math.max(MIN_PANEL, Math.min(kept.width ?? across * 0.5, most)));
  useEffect(() => {
    onWidth(width);
    return () => onWidth(0);
  }, [width, onWidth]);

  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void panel.current?.requestFullscreen().catch(() => undefined);
  };

  const drag = (down: ReactPointerEvent<HTMLElement>) => {
    down.preventDefault();
    const handle = down.currentTarget;
    handle.setPointerCapture(down.pointerId);
    const startX = down.clientX;
    const startWidth = width;
    setDragging(true);
    const move = (e: PointerEvent) => setKept((k) => ({ ...k, width: Math.round(startWidth + startX - e.clientX) }));
    const up = () => {
      setDragging(false);
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };
  const nudge = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const step = e.shiftKey ? 120 : 30;
    setKept((k) => ({ ...k, width: width + (e.key === "ArrowLeft" ? step : -step) }));
  };

  const screen = size ?? SCREENS.find((d) => d.id === kept.screen) ?? SCREENS[0];
  // Content with its own size: the screen it is on (near enough), or else the one last asked for
  // (an app may stop at its own smallest size, or at the edge of the monitor).
  const chosen = !size
    ? kept.screen
    : (SCREENS.find((d) => Math.abs(d.width - size.width) <= 40 && Math.abs(d.height - size.height) <= 40)?.id ?? picked);
  const choose = (d: (typeof SCREENS)[number]) => {
    if (size) {
      setPicked(d.id);
      onScreen?.({ width: d.width, height: d.height });
    } else setKept((k) => ({ ...k, screen: d.id }));
  };
  const scale = Math.min(1, (room.width - 24) / screen.width, (room.height - 24) / screen.height);
  const fits = room.width > 0 && scale > 0;
  return (
    <aside
      ref={panel}
      className={`deck-pv${full ? " is-full" : ""}${dragging ? " is-dragging" : ""}`}
      style={full ? undefined : { width }}
      aria-label={label}
    >
      {!full && (
        <span
          className="deck-pv-grip"
          role="separator"
          aria-orientation="vertical"
          aria-label="Drag to change the width of the preview panel"
          tabIndex={0}
          onPointerDown={drag}
          onKeyDown={nudge}
        />
      )}
      <div className="deck-pv-bar">
        {lead}
        {!plain && (!size || onScreen) && (
          <div className="deck-box-widths" role="group" aria-label="Screen to preview on">
            {SCREENS.map((d) => (
              <button
                key={d.id}
                type="button"
                className={chosen === d.id ? "is-active" : undefined}
                aria-pressed={chosen === d.id}
                onClick={() => choose(d)}
              >
                {d.name}
              </button>
            ))}
          </div>
        )}
        <div className="deck-box-tools">
          {extra}
          <button type="button" onClick={toggleFull}>
            {full ? "Exit full screen" : "Full screen"}
          </button>
          {!full && (
            <button type="button" className="is-strong" onClick={onClose}>
              Close
            </button>
          )}
        </div>
      </div>
      <div className="deck-pv-info">
        {status}
        {!plain && fits && (
          <span className="deck-box-size">
            {screen.width} × {screen.height} at {Math.round(scale * 100)}%
          </span>
        )}
      </div>
      <div ref={stage} className={`deck-pv-stage${plain ? " is-plain" : ""}`}>
        <div
          className="deck-screen"
          style={
            plain || !fits
              ? undefined
              : {
                  width: screen.width,
                  height: screen.height,
                  left: Math.round((room.width - screen.width * scale) / 2),
                  top: Math.round((room.height - screen.height * scale) / 2),
                  transform: `scale(${scale})`,
                }
          }
        >
          {children}
        </div>
      </div>
    </aside>
  );
}
