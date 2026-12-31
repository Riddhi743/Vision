/* A live screen in the preview panel that the user can also work by hand: the browser
   agent's page (/api/browse) or the window of an installed app (/api/app). */
import { useCallback, useEffect, useRef, useState } from "react";
import type { ClipboardEvent, FormEvent, KeyboardEvent, MouseEvent } from "react";
import { getJson, postJson } from "../lib/api";

/** What /api/browse/screen and /api/browse/act return. */
interface ScreenReply {
  open: boolean;
  /** The agent is working on the page, so it cannot be worked by hand just now. */
  busy: boolean;
  /** The real browser window is parked off the screen. */
  hidden: boolean;
  stamp: number;
  width: number;
  height: number;
  title: string;
  url: string;
  /** For an app window: which one. */
  id?: number;
  /** Left out when the picture has not changed. */
  image?: string;
}

export interface ScreenState extends Omit<ScreenReply, "image"> {
  image: string | null;
  error: string | null;
}

export type ScreenAction =
  | { kind: "click"; x: number; y: number; double?: boolean }
  | { kind: "scroll"; x: number; y: number; dy: number }
  | { kind: "type"; text: string }
  | { kind: "key"; key: string }
  | { kind: "go"; url: string }
  | { kind: "back" | "forward" | "reload" | "open" | "refresh" | "release" }
  | { kind: "move"; x: number; y: number }
  | { kind: "size"; width: number; height: number }
  | { kind: "window"; show: boolean };

const EMPTY: ScreenState = {
  open: false, busy: false, hidden: false, stamp: 0, width: 0, height: 0, title: "", url: "", image: null, error: null,
};

/** Keeps the picture of the page fresh while `on`, and sends what the user does to it, in order. */
export function useScreen(on: boolean, base: "/api/browse" | "/api/app" = "/api/browse") {
  const [state, setState] = useState<ScreenState>(EMPTY);
  const stamp = useRef(0);
  const queue = useRef<Promise<void>>(Promise.resolve());

  const take = useCallback((next: ScreenReply, error: string | null = null) => {
    stamp.current = next.open ? next.stamp : 0;
    setState((s) => ({ ...s, ...next, image: next.open ? (next.image ?? s.image) : null, error }));
  }, []);

  useEffect(() => {
    if (!on) return;
    let going = true;
    let timer = 0;
    const tick = async () => {
      try {
        const next = await getJson<ScreenReply>(`${base}/screen?have=${stamp.current}`);
        if (going) setState((s) => ({ ...s, ...next, image: next.open ? (next.image ?? s.image) : null }));
        if (going) stamp.current = next.open ? next.stamp : 0;
      } catch {
        /* the server is away for a moment: keep the last picture */
      }
      // An app's picture comes through its own live feed (see BrowserScreen); this is only its name and size.
      if (going) timer = window.setTimeout(tick, base === "/api/app" ? 1000 : 600);
    };
    void tick();
    return () => {
      going = false;
      window.clearTimeout(timer);
    };
  }, [on, base]);

  const act = useCallback(
    (action: ScreenAction) => {
      queue.current = queue.current.then(async () => {
        try {
          take(await postJson<ScreenReply>(`${base}/act`, action));
        } catch (e) {
          setState((s) => ({ ...s, error: e instanceof Error ? e.message : "That did not work." }));
        }
      });
      return queue.current;
    },
    [take, base],
  );

  return { state, act, take };
}

/** Keys that are sent as a key press; anything else that prints is sent as typed text. */
const KEYS = new Set([
  "Enter", "Tab", "Backspace", "Delete", "Escape", "Home", "End", "PageUp", "PageDown",
  "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
]);

export function BrowserScreen({
  state,
  act,
  app,
}: {
  state: ScreenState;
  act: (a: ScreenAction) => Promise<void>;
  /** The screen is an app window, not the browser: nothing to open from here. */
  app?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const typed = useRef("");
  const typeTimer = useRef(0);
  const wheel = useRef({ x: 0, y: 0, dy: 0, timer: 0 });
  const size = useRef({ width: state.width, height: state.height });
  size.current = { width: state.width, height: state.height };

  const pic = useRef<HTMLImageElement>(null);
  const first = useRef<string | null>(null);
  first.current = state.image;

  /** Where on the real page a pointer on the (scaled) picture is. */
  const spot = (clientX: number, clientY: number) => {
    const r = box.current!.getBoundingClientRect();
    const live = app && pic.current?.naturalWidth ? pic.current : null;   // the live picture knows its own size
    return {
      x: Math.round(((clientX - r.left) / r.width) * (live ? live.naturalWidth : size.current.width)),
      y: Math.round(((clientY - r.top) / r.height) * (live ? live.naturalHeight : size.current.height)),
    };
  };

  // An app's picture is live: each new one is asked for the moment the last arrives, and the
  // server answers as soon as the window changes. It goes straight onto the screen.
  const hasPicture = state.image !== null;
  useEffect(() => {
    if (!app || !hasPicture) return;
    let going = true;
    let have = 0;
    let url = "";
    const rest = (ms: number) => new Promise((done) => window.setTimeout(done, ms));
    if (pic.current && !pic.current.getAttribute("src") && first.current) pic.current.src = first.current;
    void (async () => {
      while (going) {
        try {
          const r = await fetch(`/api/app/frame?have=${have}`, { cache: "no-store" });
          if (!going) break;
          if (r.status === 200) {
            have = Number(r.headers.get("X-Stamp")) || 0;
            const next = URL.createObjectURL(await r.blob());
            const el = pic.current;
            const old = url;
            url = next;
            if (el) {
              el.src = next;
              await el.decode().catch(() => undefined);
            }
            if (old) URL.revokeObjectURL(old);
          } else if (r.status !== 204) await rest(500);
        } catch {
          await rest(800); // the server is away for a moment
        }
      }
    })();
    return () => {
      going = false;
    };
  }, [app, hasPicture]);

  // An app is kept ready (in front, unseen) while it is being worked from here, which is what makes
  // each click quick. It is let go a moment after the pointer leaves the picture, and when this closes.
  const holding = useRef(false);
  const leaveTimer = useRef(0);
  const send = useCallback(
    (a: ScreenAction) => {
      if (app) holding.current = a.kind !== "release";
      return act(a);
    },
    [act, app],
  );
  const letGo = useCallback(() => {
    window.clearTimeout(leaveTimer.current);
    if (holding.current) void send({ kind: "release" });
  }, [send]);
  useEffect(() => letGo, [letGo]);

  // Once the user has clicked into the app's picture, coming back to it with the pointer wakes
  // the app before the click, and moving over it lights up what is under the pointer.
  const enterTimer = useRef(0);
  const moving = useRef({ at: 0, busy: false });
  const enter = () => {
    window.clearTimeout(leaveTimer.current);
    if (!app || holding.current || document.activeElement !== box.current) return;
    window.clearTimeout(enterTimer.current);
    enterTimer.current = window.setTimeout(() => void send({ kind: "refresh" }), 100);
  };
  const leave = () => {
    window.clearTimeout(enterTimer.current);
    window.clearTimeout(leaveTimer.current);
    leaveTimer.current = window.setTimeout(letGo, 500);
  };
  const move = (e: { clientX: number; clientY: number }) => {
    const m = moving.current;
    const now = performance.now();
    if (!app || !holding.current || m.busy || now - m.at < 40) return;
    m.at = now;
    m.busy = true;
    postJson("/api/app/act", { kind: "move", ...spot(e.clientX, e.clientY) })
      .catch(() => undefined)
      .finally(() => {
        m.busy = false;
      });
  };

  const flush = useCallback(() => {
    window.clearTimeout(typeTimer.current);
    const text = typed.current;
    typed.current = "";
    if (text) void send({ kind: "type", text });
  }, [send]);

  // Scrolling: collected for a moment, so one flick of the wheel is one request.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const w = wheel.current;
      Object.assign(w, spot(e.clientX, e.clientY));
      w.dy += e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
      if (!w.timer)
        w.timer = window.setTimeout(() => {
          const dy = w.dy;
          w.dy = 0;
          w.timer = 0;
          if (dy) void send({ kind: "scroll", x: w.x, y: w.y, dy });
        }, 90);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [send, state.image === null]);

  if (!state.image)
    return (
      <div className="deck-remote is-empty">
        <p>
          {app
            ? state.open
              ? "Getting the picture of the window"
              : "Choose an app window from the list above to show it here."
            : state.open
              ? "Opening the page"
              : "The browser is not open yet."}
        </p>
        {!state.open && !app && (
          <button type="button" className="hud-button" onClick={() => void act({ kind: "open" })}>
            Open the browser
          </button>
        )}
        {state.error && <p className="hud-error">{state.error}</p>}
      </div>
    );

  const click = (e: MouseEvent) => {
    box.current?.focus();
    if (state.busy) return;
    flush();
    void send({ kind: "click", ...spot(e.clientX, e.clientY), double: e.detail === 2 });
  };
  const keyDown = (e: KeyboardEvent) => {
    if (state.busy || e.metaKey) return;
    if (e.ctrlKey && e.key.toLowerCase() === "v") return; // comes in as a paste
    const held = `${e.ctrlKey ? "Control+" : ""}${e.altKey ? "Alt+" : ""}`;
    if (e.key.length === 1 && !held) {
      e.preventDefault();
      typed.current += e.key;
      window.clearTimeout(typeTimer.current);
      typeTimer.current = window.setTimeout(flush, 110);
      return;
    }
    const key = KEYS.has(e.key) ? e.key : /^[a-z0-9]$/i.test(e.key) && held ? e.key.toLowerCase() : "";
    if (!key) return;
    e.preventDefault();
    flush();
    void send({ kind: "key", key: `${held}${e.shiftKey && KEYS.has(e.key) ? "Shift+" : ""}${key}` });
  };
  const paste = (e: ClipboardEvent) => {
    e.preventDefault();
    if (state.busy) return;
    flush();
    const text = e.clipboardData.getData("text");
    if (text) void send({ kind: "type", text });
  };

  return (
    <div
      ref={box}
      className={`deck-remote${state.busy ? " is-busy" : ""}`}
      tabIndex={0}
      role="application"
      aria-label={`${app ? "The app window" : "The browser, showing"} ${state.title || state.url || "a page"}. Click, scroll and type to work it yourself.`}
      onClick={click}
      onKeyDown={keyDown}
      onPaste={paste}
      onBlur={flush}
      onPointerEnter={enter}
      onPointerLeave={leave}
      onPointerMove={move}
    >
      {app ? <img ref={pic} alt="" draggable={false} /> : <img src={state.image} alt="" draggable={false} />}
    </div>
  );
}

/** Back, reload and the address of the page, for the top of the panel. */
export function ScreenAddress({ state, act }: { state: ScreenState; act: (a: ScreenAction) => Promise<void> }) {
  const [text, setText] = useState(state.url);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setText(state.url);
  }, [state.url, editing]);
  const go = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur();
    if (text.trim()) void act({ kind: "go", url: text.trim() });
  };
  return (
    <form className="deck-remote-bar" onSubmit={go}>
      <button type="button" disabled={state.busy || !state.open} onClick={() => void act({ kind: "back" })} aria-label="Back" title="Back">
        ←
      </button>
      <button type="button" disabled={state.busy || !state.open} onClick={() => void act({ kind: "reload" })} aria-label="Reload" title="Reload">
        ↻
      </button>
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onFocus={(e) => {
          setEditing(true);
          e.target.select();
        }}
        onBlur={() => setEditing(false)}
        disabled={state.busy}
        placeholder="Type an address and press Enter"
        aria-label="Address of the page"
        spellCheck={false}
      />
    </form>
  );
}

/** The list of open app windows, for choosing which one the panel shows. */
export function AppPicker({ current, onPicked }: { current: number | undefined; onPicked: (next: ScreenReply) => void }) {
  const [list, setList] = useState<{ id: number; title: string }[]>([]);
  const load = useCallback(async () => {
    try {
      setList((await getJson<{ windows: { id: number; title: string }[] }>("/api/app/windows")).windows);
    } catch {
      /* the list just stays as it was */
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load, current]);
  return (
    <select
      className="deck-remote-pick"
      aria-label="App window to show"
      value={current && list.some((w) => w.id === current) ? current : ""}
      onPointerDown={() => void load()}
      onChange={async (e) => {
        const id = Number(e.target.value);
        if (id) onPicked(await postJson<ScreenReply>("/api/app/attach", { id }));
      }}
    >
      <option value="">Choose an app window</option>
      {list.map((w) => (
        <option key={w.id} value={w.id}>
          {w.title}
        </option>
      ))}
    </select>
  );
}
