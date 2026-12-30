import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DragEvent, FormEvent } from "react";
import { AGENTS, pickAgent } from "../vision/agents";
import { sayAloud, stopSpeaking, translateText } from "../vision/speech";
import { useVoice } from "../vision/useVoice";
import { useWake } from "../vision/useWake";
import type { Heard } from "../vision/useVoice";
import { Signal } from "./Fx";
import * as sfx from "./sfx";
import type { OrbPhase } from "./Orb";
import { Suit } from "./Suit";
import { FeatureArt, QuickIcon } from "./Icons";
import type { QuickId } from "./Icons";
import { Core } from "./Holo";
import { CodeView, LiveFrame, pageIn, useLive, writingWhat, PreviewBox } from "./Live";
import { getJson, ping, postJson, readReference, uploadFile, uploadVideo } from "./api";
import type { PhoneState, VideoReply, VideoState } from "./api";
import type { Answer, BrowseReply, ChatReply, Dataset, Reference, Research, Site, SiteReply, Table } from "./api";
import "./hud.css";
import "./dash.css";
import "./deck.css";

/* ---------- Settings you are likely to change ---------- */

/** Agents with a working backend. The rest answer "not connected yet". */
const CONNECTED = new Set(["analytics", "website", "browser", "research", "computer", "video"]);

/** Agents that act step by step and may stop to ask: one tab, one endpoint and one wording each. */
type Worker = "browser" | "computer";
const WORKERS: Record<Worker, { url: string; yes: string; no: string; yesSay: string; noSay: string; empty: string }> = {
  browser: {
    url: "/api/browse",
    yes: "Yes, place the order",
    no: "No, don’t order",
    yesSay: "Yes, place the order.",
    noSay: "No, do not place the order.",
    empty:
      "Ask for something on a website and a browser window opens to do it. Try “Open Zomato and find me the best biryani”. It asks you before it orders or pays for anything.",
  },
  computer: {
    url: "/api/computer",
    yes: "Yes, go ahead",
    no: "No, don’t",
    yesSay: "Yes, go ahead.",
    noSay: "No, do not do that.",
    empty:
      "Ask for something to be done on this PC: “open Notepad”, “how much disk space is left”, “find the PDF I downloaded yesterday”. Anything that changes or deletes something is shown to you for a yes first.",
  },
};

/* One look: neon ribbons on near-black. The colours are in wave.css. */
const THEMES = [{ id: "wave", name: "Wave" }] as const;
type ThemeId = (typeof THEMES)[number]["id"];

/** With Flow on, the console moves to the next theme this often (milliseconds). */
const FLOW_EVERY = 30000;

/** "call Rahul", "please dial 98765 43210": what follows the verb is who to call. */
const CALL_REQUEST = /^\s*(?:please\s+|can you\s+|could you\s+)?(?:call|dial|ring|phone)\s+(.+)$/i;
const SAID_YES = /\b(yes|yeah|yep|ok|okay|sure|call|go ahead|do it|haan|ha)\b/i;
const SAID_NO = /\b(no|nope|don'?t|do not|cancel|stop|wait|nahi|mat)\b/i;

/** Languages you can speak in. The code is what the browser's speech recognition expects. */
const SPEECH_LANGS = [
  { code: "", name: "Auto" },
  { code: "en-IN", name: "English" },
  { code: "hi-IN", name: "हिन्दी" },
  { code: "bn-IN", name: "বাংলা" },
  { code: "ta-IN", name: "தமிழ்" },
  { code: "te-IN", name: "తెలుగు" },
  { code: "mr-IN", name: "मराठी" },
  { code: "gu-IN", name: "ગુજરાતી" },
  { code: "kn-IN", name: "ಕನ್ನಡ" },
  { code: "ml-IN", name: "മലയാളം" },
];

/** The real steps of every request, shown under the orb. */
const STAGES = ["Route", "Run", "Reply"];

type Tab = "answer" | "evidence" | "site" | "video" | "browser" | "research" | "computer";
const TABS: Tab[] = ["answer", "evidence", "site", "video", "browser", "research", "computer"];
const TAB_NAMES: Record<Tab, string> = {
  answer: "Answer",
  evidence: "Evidence",
  site: "Website",
  video: "Video",
  browser: "Browser",
  research: "Research",
  computer: "Computer",
};
/* What each Explore tab is for, shown while it is still empty. Icons are one path on a 24 by 24 grid. */
const TAB_INFO: Record<Tab, { icon: string; title: string; about: string; tries: string[] }> = {
  answer: {
    icon: "M4 5h16v11H9l-5 4z",
    title: "Ask anything",
    about: "Answers show up here. Load a file under Analytics and you can ask about your own data too.",
    tries: ["What can you do?", "Explain black holes in simple words", "What is the total by month?"],
  },
  evidence: {
    icon: "M12 3l8 3v6c0 4.500-3.200 8-8 9-4.800-1-8-4.500-8-9V6zM9 12l2 2 4-4",
    title: "Proof behind the answer",
    about: "The query that was run, the source it used and any assumptions appear here after a data answer.",
    tries: [],
  },
  site: {
    icon: "M3 5h18v14H3zM3 9h18M7 7h.01",
    title: "Build a website",
    about: "Describe a site, give a link to clone, or add a reference image. The live preview appears here.",
    tries: ["Build a landing page for a coffee subscription", "Build a portfolio site for a photographer"],
  },
  video: {
    icon: "M4 5h12v14H4zM16 10l5-3v10l-5-3",
    title: "Edit a video",
    about: "Upload a clip, then say what to change. The player reloads after every edit. Up to 500 MB and 20 minutes.",
    tries: ["Add captions to my video", "Make it a reel", "Cut the first five seconds"],
  },
  browser: {
    icon: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c3 3.200 3 14.800 0 18M12 3c-3 3.200-3 14.800 0 18",
    title: "Browse for me",
    about: "VISION opens a browser, finds what you asked for and always checks with you before ordering.",
    tries: ["Find the best biryani near me", "Search flights from Delhi to Mumbai"],
  },
  research: {
    icon: "M10.500 4a6.500 6.500 0 1 0 0 13 6.500 6.500 0 0 0 0-13zM15.500 15.500L21 21",
    title: "Research with sources",
    about: "Findings, how sure it is and the pages it read appear here.",
    tries: ["Is it true that we only use ten percent of our brain?", "Research the latest news about electric cars"],
  },
  computer: {
    icon: "M3 5h18v11H3zM8 20h8M12 16v4",
    title: "Control this PC",
    about: "Open apps, change settings and do small jobs on this computer. It asks before anything risky.",
    tries: ["Open Notepad", "What apps are open right now?"],
  },
};
const KIND_NAMES: Record<LogKind, string> = {
  heard: "You said",
  typed: "You typed",
  file: "File",
  route: "Sent to",
  result: "Result",
  reply: "Vision",
  fault: "Problem",
};
/* Requests offered under the box on the home screen. */
const TRIES = ["What can you do?", "Latest AI news", "Build a coffee shop website", "Add captions to my video"];

/* The sections in the left menu. Each icon is one SVG path on a 24 by 24 grid. */
type View = "overview" | "results" | "data" | "memory" | "agents" | "settings" | "about";
const VIEWS: { id: View; name: string; about: string; icon: string }[] = [
  { id: "overview", name: "Home", about: "", icon: "M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" },
  {
    id: "results",
    name: "Explore",
    about: "Answers, evidence, website previews, video edits, research and what the browser and computer agents did.",
    icon: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM15.500 8.500l-2 5-5 2 2-5z",
  },
  {
    id: "data",
    name: "Analytics",
    about: "Upload a CSV, Excel or JSON file, then ask questions about it.",
    icon: "M4 20V11M10 20V5M16 20v-6M22 20H2M15 5h5v5M20 5l-6 6",
  },
  {
    id: "memory",
    name: "Memory",
    about: "Everything that was said and done in this session, in order.",
    icon: "M8 8h8v8H8zM10 3v5M14 3v5M10 16v5M14 16v5M3 10h5M3 14h5M16 10h5M16 14h5",
  },
  {
    id: "agents",
    name: "Tools",
    about: "The agents VISION can hand a request to, and calls through your phone.",
    icon: "M14.500 6.500a4 4 0 0 0-5.300 5.300L3 18l3 3 6.200-6.200a4 4 0 0 0 5.300-5.300L15 12l-2.500-.5L12 9z",
  },
  {
    id: "settings",
    name: "Settings",
    about: "Your name, voice, wake word, sounds and the connection to the backend.",
    icon: "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19 12c0-.4 0-.9-.1-1.300l2-1.500-2-3.400-2.300.9c-.7-.5-1.400-1-2.200-1.300L14 3h-4l-.4 2.400c-.8.3-1.500.8-2.200 1.300l-2.300-.9-2 3.400 2 1.500c-.1.9-.1 1.700 0 2.600l-2 1.500 2 3.400 2.300-.9c.7.5 1.400 1 2.200 1.300L10 21h4l.4-2.400c.8-.3 1.500-.8 2.200-1.300l2.300.9 2-3.400-2-1.500c.1-.4.1-.9.1-1.300z",
  },
  {
    id: "about",
    name: "About",
    about: "What this console is and what it can do.",
    icon: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v6M12 7.500v.5",
  },
];
const VERSION = "1.0.0";
/* The four rings of the system monitor. */
const GAUGES = [
  { id: "cpu", name: "CPU", colour: "#2aa9ff" },
  { id: "ram", name: "RAM", colour: "#8b5cf6" },
  { id: "gpu", name: "GPU", colour: "#22e58b" },
  { id: "disk", name: "Disk", colour: "#ff9a2e" },
] as const;
interface SystemLoad {
  cpu: number;
  ram: number;
  gpu: number | null;
  disk: number;
}
/* Shortcuts on the home screen: each opens a section or starts a request in the box. */
const QUICK: { id: QuickId; name: string; view?: View; draft?: string }[] = [
  { id: "search", name: "Search Web", draft: "Search the web for " },
  { id: "data", name: "Analyze Data", view: "data" },
  { id: "tool", name: "Run Tool", view: "agents" },
  { id: "files", name: "Open Files", draft: "Open the folder " },
];
/* The two newest things VISION learned, shown on the home screen. */
const FEATURES: { tab: "video" | "site"; name: string; about: string }[] = [
  { tab: "video", name: "Video Editor", about: "Trim · Captions · Reels" },
  { tab: "site", name: "Website Builder", about: "Build · Clone · Edit" },
];
const SOURCE_USE = { cited: "Cited", read: "Read", found: "Found" } as const;
type LogKind = "heard" | "typed" | "file" | "route" | "result" | "reply" | "fault";
interface LogEntry {
  id: number;
  at: Date;
  kind: LogKind;
  text: string;
}
interface Link {
  online: boolean | null;
  ms: number | null;
  model?: string;
}

const clockTime = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});
const longDate = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "2-digit", year: "numeric" });
/* The short name of this machine's time zone, such as IST. */
const ZONE =
  new Intl.DateTimeFormat("en-IN", { timeZoneName: "short" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")
    ?.value ?? "";
/** "5s ago", "3m ago", "2h ago". */
function ago(at: Date, now: Date): string {
  const seconds = Math.max(0, Math.round((now.getTime() - at.getTime()) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  return `${Math.floor(seconds / 3600)}h ago`;
}
/* The mark in the top bar: rings and spokes around a bright centre. */
function Emblem({ size }: { size: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 48 48" fill="none" stroke="currentColor">
      <circle cx="24" cy="24" r="22" strokeWidth="1.500" opacity="0.9" />
      <circle cx="24" cy="24" r="15" strokeWidth="4" strokeDasharray="7.850 3.930" opacity="0.95" />
      <circle cx="24" cy="24" r="8" strokeWidth="1.500" />
      <circle cx="24" cy="24" r="4" fill="currentColor" stroke="none" />
    </svg>
  );
}
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

/* The console's look changed to the wave. The first time this version opens, start on the
   Wave theme with the colour flow off, whatever was saved before; after that, saved choices hold. */
const NEW_LOOK = (() => {
  try {
    if (window.localStorage.getItem("vision-console-look") === "wave") return false;
    window.localStorage.setItem("vision-console-look", "wave");
  } catch {
    /* storage can be unavailable; the defaults below already give the new look */
  }
  return true;
})();

function savedTheme(): ThemeId {
  if (NEW_LOOK) return "wave";
  try {
    const saved = window.localStorage.getItem("vision-console-theme");
    if (THEMES.some((t) => t.id === saved)) return saved as ThemeId;
  } catch {
    /* storage can be unavailable; the default theme is fine */
  }
  return "wave";
}

/* ---------- Small pieces ---------- */

/* Text that writes itself out, as if being transmitted. Screen readers get it whole. */
function Typed({ text }: { text: string }) {
  const [shown, setShown] = useState(text.length);
  useEffect(() => {
    if (!text || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setShown(text.length);
      return;
    }
    setShown(0);
    const step = Math.max(1, Math.ceil(text.length / 70));
    const timer = window.setInterval(() => {
      setShown((n) => {
        if (n + step >= text.length) window.clearInterval(timer);
        return Math.min(text.length, n + step);
      });
    }, 22);
    return () => window.clearInterval(timer);
  }, [text]);
  return (
    <>
      <span aria-hidden="true">
        {text.slice(0, shown)}
        {shown < text.length && <span className="hud-caret" />}
      </span>
      <span className="hud-sr">{text}</span>
    </>
  );
}

function DataTable({ table, caption }: { table: Table; caption: string }) {
  return (
    <figure className="hud-figure">
      <div className="hud-scroll" tabIndex={0} role="region" aria-label={caption}>
        <table className="hud-table">
          <thead>
            <tr>
              {table.columns.map((column) => (
                <th key={column} scope="col">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row, r) => (
              <tr key={r}>
                {row.map((cell, c) => (
                  <td key={c} className={typeof cell === "number" ? "is-num" : undefined}>
                    {cell === null ? "" : typeof cell === "number" ? number.format(cell) : String(cell)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <figcaption>
        {caption}
        {table.total > table.rows.length ? `, first ${table.rows.length} of ${table.total} rows` : ""}
      </figcaption>
    </figure>
  );
}

/*
 * A ranked bar chart for a result with one label column and one number column.
 * Drawn only when that is what the result is; every value is also in the table below.
 */
function Bars({ table }: { table: Table }) {
  const chart = useMemo(() => {
    if (table.rows.length < 2 || table.rows.length > 40) return null;
    const isNumber = (c: number) =>
      table.columns[c] !== "source_row" &&
      table.rows.every((row) => row[c] === null || typeof row[c] === "number") &&
      table.rows.some((row) => typeof row[c] === "number");
    const valueCol = table.columns.findIndex((_, c) => isNumber(c));
    const labelCol = table.columns.findIndex(
      (name, c) => c !== valueCol && name !== "source_row" && !isNumber(c),
    );
    if (valueCol < 0 || labelCol < 0) return null;
    const rows = table.rows.slice(0, 12).map((row) => ({
      label: String(row[labelCol] ?? "(empty)"),
      value: (row[valueCol] as number | null) ?? 0,
    }));
    const max = Math.max(...rows.map((r) => r.value));
    if (max <= 0 || rows.some((r) => r.value < 0)) return null;
    return { rows, max, value: table.columns[valueCol], label: table.columns[labelCol] };
  }, [table]);

  if (!chart) return null;
  const top = chart.rows.findIndex((r) => r.value === chart.max);
  return (
    <figure className="hud-figure">
      <ul className="hud-bars">
        {chart.rows.map((row, i) => (
          <li
            key={row.label + i}
            className={i === top ? "is-top" : undefined}
            tabIndex={0}
            title={`${row.label}: ${number.format(row.value)}`}
          >
            <span className="hud-bar-label">{row.label}</span>
            <span className="hud-bar-track">
              <span>
                <span
                  className="hud-bar"
                  style={{ width: `${(row.value / chart.max) * 100}%`, animationDelay: `${i * 70}ms` }}
                />
              </span>
              <span className="hud-bar-value">{number.format(row.value)}</span>
            </span>
          </li>
        ))}
      </ul>
      <figcaption>
        {chart.value} by {chart.label}
        {table.rows.length > chart.rows.length ? `, first ${chart.rows.length} rows` : ""}. Hover a
        bar for its value.
      </figcaption>
    </figure>
  );
}

/* ---------- The console ---------- */

export interface HudProps {
  /** Speech language for the live preview, e.g. "hi-IN". Defaults to the browser language. */
  lang?: string;
}

export default function Hud({ lang }: HudProps) {
  const [theme, setTheme] = useState<ThemeId>(savedTheme);
  const [phase, setPhase] = useState<OrbPhase>("idle");
  const [stage, setStage] = useState(-1);
  const [activeAgent, setActiveAgent] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [reply, setReply] = useState("");
  const [draft, setDraft] = useState("");
  const [speak, setSpeak] = useState(true);
  const [flow] = useState(() => {
    try {
      return !NEW_LOOK && window.localStorage.getItem("vision-console-flow") === "on";
    } catch {
      return false;
    }
  });
  /* The two side panels are drawers, closed until asked for, so the wave has the screen. */
  const [view, setView] = useState<View>("overview");
  const [calm, setCalm] = useState(false);
  const [userName, setUserName] = useState(() => {
    try {
      return window.localStorage.getItem("vision-console-name") ?? "Riddhi";
    } catch {
      return "Riddhi";
    }
  });
  const inputRef = useRef<HTMLInputElement>(null);
  const [sys, setSys] = useState<SystemLoad | null>(null);
  const [cpuPast, setCpuPast] = useState<number[]>([]);
  const [speechLang, setSpeechLang] = useState(() => {
    try {
      return window.localStorage.getItem("vision-console-speech") ?? "";
    } catch {
      return "";
    }
  });
  /* "Hey Vision": off until switched on, because the microphone then stays open. */
  const [wake, setWake] = useState(() => {
    try {
      return window.localStorage.getItem("vision-console-wake") === "on";
    } catch {
      return false;
    }
  });
  /* True while a request started by the wake word is being heard: it ends by itself. */
  const [handsFree, setHandsFree] = useState(false);
  const [sound, setSound] = useState(() => {
    try {
      return window.localStorage.getItem("vision-console-sound") !== "off";
    } catch {
      return true;
    }
  });

  const [dataset, setDataset] = useState<Dataset | null>(null);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [site, setSite] = useState<Site | null>(null);
  /* Website builder conversation: its id on the backend, the question it is waiting on,
     and the reference image. `data` is set until the image has been sent. */
  const [siteId, setSiteId] = useState<string | null>(null);
  const [siteAsk, setSiteAsk] = useState<string | null>(null);
  const [reference, setReference] = useState<{ name: string; data: string | null } | null>(null);
  const dropReference = useRef(false);
  /* Browser agent: its last reply, and everything it has done in this conversation. */
  const [found, setFound] = useState<(Research & { question: string }) | null>(null);
  /* Phone: whether calls can be made, the contacts, and a call waiting for a yes or no. */
  const [phone, setPhone] = useState<PhoneState | null>(null);
  const [callAsk, setCallAsk] = useState<{ name: string; number: string } | null>(null);
  const [contactName, setContactName] = useState("");
  const [contactNumber, setContactNumber] = useState("");
  /* Browser and computer agents: the last reply of each, and what each has done so far. */
  const [works, setWorks] = useState<Record<Worker, BrowseReply | null>>({ browser: null, computer: null });
  const [workSteps, setWorkSteps] = useState<Record<Worker, string[]>>({ browser: [], computer: [] });
  const working = useRef<{ worker: Worker; id: string } | null>(null); // request in flight, so Cancel can stop it
  const imageInput = useRef<HTMLInputElement>(null);
  const videoInput = useRef<HTMLInputElement>(null);
  const [video, setVideo] = useState<VideoState | null>(null);
  const [videoAsk, setVideoAsk] = useState<string | null>(null);
  const [videoLoading, setVideoLoading] = useState(false);
  const [videoSent, setVideoSent] = useState(0); // how much of the upload has gone, 0..1
  const [prepId, setPrepId] = useState<string | null>(null); // the upload being prepared, to watch it
  const prep = useLive(videoSent >= 1 ? prepId : null);
  const [dropping, setDropping] = useState(false); // a file is being dragged over the page
  const dragDepth = useRef(0);
  const videoBusy = useRef<string | null>(null); // session of the edit in flight, so Cancel can stop it
  const [uploading, setUploading] = useState(false);
  const [tab, setTab] = useState<Tab>("answer");
  /* The request being watched while it runs (see Live.tsx), and which tab it belongs to. */
  const [watching, setWatching] = useState<{ id: string; tab: "site" | "video" } | null>(null);
  const live = useLive(watching?.id ?? null);
  const [siteView, setSiteView] = useState<"preview" | "code">("preview");

  const [log, setLog] = useState<LogEntry[]>([]);
  const [link, setLink] = useState<Link>({ online: null, ms: null });
  const [language, setLanguage] = useState("");
  const [now, setNow] = useState(() => new Date());

  const rootRef = useRef<HTMLDivElement>(null);
  const levelRef = useRef(0);
  const spectrumRef = useRef<Uint8Array | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const logEnd = useRef<HTMLLIElement>(null);
  const runId = useRef(0);
  const chatId = useRef<string | null>(null); // keeps general questions in one conversation
  const logId = useRef(0);
  const phaseRef = useRef<OrbPhase>("idle");
  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  /* The background layers shift a little against the pointer, which is what gives them depth. */
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let frame = 0;
    const move = (e: PointerEvent) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const root = rootRef.current;
        if (!root) return;
        root.style.setProperty("--px", ((e.clientX / window.innerWidth) * 2 - 1).toFixed(3));
        root.style.setProperty("--py", ((e.clientY / window.innerHeight) * 2 - 1).toFixed(3));
      });
    };
    window.addEventListener("pointermove", move);
    return () => {
      window.removeEventListener("pointermove", move);
      cancelAnimationFrame(frame);
    };
  }, []);

  const note = useCallback((kind: LogKind, text: string) => {
    if (kind === "fault") sfx.fault();
    setLog((entries) => [...entries.slice(-59), { id: ++logId.current, at: new Date(), kind, text }]);
  }, []);

  /* Loudness from the mic or from VISION's voice: drives the orb and the level arc. */
  const setLevel = useCallback((level: number, spectrum?: Uint8Array) => {
    levelRef.current = level;
    spectrumRef.current = spectrum && spectrum.length ? spectrum : null;
    rootRef.current?.style.setProperty("--level", level.toFixed(3));
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem("vision-console-theme", theme);
    } catch {
      /* not saved; nothing else to do */
    }
  }, [theme]);

  /* Flow: every 30 seconds move to the next theme. The colours blend across (see fx.css).
     Picking a theme by hand restarts the 30 seconds from that theme. */
  useEffect(() => {
    try {
      window.localStorage.setItem("vision-console-flow", flow ? "on" : "off");
    } catch {
      /* not saved; nothing else to do */
    }
    if (!flow) return;
    const timer = window.setTimeout(() => {
      const at = THEMES.findIndex((t) => t.id === theme);
      setTheme(THEMES[(at + 1) % THEMES.length].id);
    }, FLOW_EVERY);
    return () => window.clearTimeout(timer);
  }, [flow, theme]);

  /* Interface sounds: on or off, and one cue for each change of state. */
  useEffect(() => {
    sfx.setEnabled(sound);
    try {
      window.localStorage.setItem("vision-console-sound", sound ? "on" : "off");
    } catch {
      /* not saved; nothing else to do */
    }
  }, [sound]);
  const soundPhase = useRef<OrbPhase>("idle");
  useEffect(() => {
    const from = soundPhase.current;
    soundPhase.current = phase;
    if (from === phase) return;
    if (phase === "listening") sfx.listen();
    if (from === "listening") sfx.heard();
    if (phase === "working") sfx.startWork();
    if (from === "working") {
      sfx.stopWork();
      if (stage >= 2) sfx.reply();
    }
  }, [phase, stage]);
  useEffect(() => sfx.stopWork, []);

  /* Is a phone connected for calls? Asked every ten seconds. */
  useEffect(() => {
    let stopped = false;
    const check = async () => {
      try {
        const next = await getJson<PhoneState>("/api/phone");
        if (!stopped) setPhone(next);
      } catch {
        if (!stopped) setPhone(null);
      }
    };
    void check();
    const poll = window.setInterval(check, 10000);
    return () => {
      stopped = true;
      window.clearInterval(poll);
    };
  }, []);

  /* Load of this PC for the system monitor, every two seconds while the home screen shows. */
  useEffect(() => {
    if (view !== "overview") return;
    let stopped = false;
    const check = async () => {
      try {
        const next = await getJson<SystemLoad>("/api/system");
        if (stopped) return;
        setSys(next);
        setCpuPast((past) => [...past.slice(-29), next.cpu]);
      } catch {
        if (!stopped) setSys(null);
      }
    };
    void check();
    const poll = window.setInterval(check, 2000);
    return () => {
      stopped = true;
      window.clearInterval(poll);
    };
  }, [view]);

  /* Clock, and a health check of the backend every five seconds. */
  useEffect(() => {
    const tick = window.setInterval(() => setNow(new Date()), 1000);
    let stopped = false;
    const check = async () => {
      const result = await ping();
      if (stopped) return;
      setLink((prev) =>
        result
          ? { online: true, ms: result.ms, model: result.model ?? prev.model }
          : { ...prev, online: false, ms: null },
      );
    };
    void check();
    const poll = window.setInterval(check, 5000);
    return () => {
      stopped = true;
      window.clearInterval(tick);
      window.clearInterval(poll);
    };
  }, []);

  useEffect(() => {
    logEnd.current?.scrollIntoView({ block: "nearest" });
  }, [log]);

  const upload = useCallback(
    async (file: File) => {
      setUploading(true);
      try {
        const next = await uploadFile(file);
        setDataset(next);
        setAnswer(null);
        setTab("answer");
        note("file", `${file.name}: ${next.rows} rows, ${next.columns.length} columns`);
      } catch (e) {
        note("fault", e instanceof Error ? e.message : "Upload failed.");
      } finally {
        setUploading(false);
      }
    },
    [note],
  );

  const addVideo = useCallback(
    async (file: File) => {
      setVideoLoading(true);
      setVideoSent(0);
      setTab("video");
      setView("results");
      try {
        const liveId = crypto.randomUUID().replace(/-/g, "");
        setPrepId(liveId);
        const next = await uploadVideo(file, video?.session_id ?? null, setVideoSent, liveId);
        const added = next.extras.length > (video?.extras.length ?? 0);
        setVideo(next);
        setVideoAsk(null);
        note("file", added ? `${file.name}: ready to join on` : `${file.name}: ${next.video?.seconds.toFixed(1)} s of video`);
      } catch (e) {
        note("fault", e instanceof Error ? e.message : "The video could not be uploaded.");
      } finally {
        setVideoLoading(false);
        setPrepId(null);
      }
    },
    [video, note],
  );

  /* A file dropped anywhere on the page goes where its kind belongs. */
  const takeFile = (file: File) => {
    const name = file.name.toLowerCase();
    if (file.type.startsWith("video/") || /\.(mp4|mov|mkv|webm|avi|m4v)$/.test(name)) void addVideo(file);
    else if (/\.(csv|xlsx|json)$/.test(name)) {
      setView("data");
      void upload(file);
    } else if (file.type.startsWith("image/")) {
      setTab("site");
      setView("results");
      void attach(file);
    } else note("fault", `${file.name}: I can take a video, an image, or a CSV, Excel or JSON file.`);
  };
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes("Files");

  /* Every spoken or typed request runs through here. */
  const run = useCallback(
    async (text: string, heard?: Heard, image?: Reference) => {
      const id = ++runId.current;
      stopSpeaking();
      const english = heard?.english || text; // agents work in English
      const spoken = heard?.language ?? "en";
      const agent = pickAgent(english);

      setQuery(text);
      setReply("");
      setLanguage(heard ? spoken : "");
      setPhase("working");
      setStage(0);
      note(heard ? "heard" : "typed", spoken === "en" ? text : `${text} (${spoken})`);

      // Route: which agent takes it
      let target: "none" | "site" | "data" | "chat" | "work" | "phone" | "video";
      let worker: Worker = "browser";
      const openTab: Worker | null = tab === "browser" || tab === "computer" ? tab : null;
      const callWho = CALL_REQUEST.exec(english)?.[1];
      // A yes or no to "Call Rahul?", or a new request to call someone.
      if (callAsk || callWho) target = "phone";
      // An answer to the builder's question, or a new reference image, goes back to the builder.
      else if (siteAsk || image) target = "site";
      // An answer to the video editor's question goes back to it.
      else if (videoAsk) target = "video";
      // So does an answer to the browser agent, and a follow-up while its tab is open.
      else if (works.browser?.waiting || works.computer?.waiting) {
        target = "work";
        worker = works.computer?.waiting ? "computer" : "browser";
      } else if (agent?.id === "browser" || agent?.id === "computer") {
        target = "work";
        worker = agent.id;
      } else if (!agent && openTab && works[openTab]) {
        target = "work";
        worker = openTab;
      }
      else if (agent?.id === "research") target = "chat"; // handled below, straight to research
      // A video request, or a follow-up ("now make it faster") while the Video tab is open.
      else if (agent?.id === "video" || (!agent && tab === "video" && video?.video)) target = "video";
      else if (agent && !CONNECTED.has(agent.id)) target = "none";
      else if (agent?.id === "website" || (agent?.id !== "analytics" && tab === "site" && site))
        target = "site";
      else if (dataset || agent?.id === "analytics") target = "data";
      else target = "chat";
      const routed =
        target === "site"
          ? "website"
          : target === "video"
            ? "video"
          : target === "data"
            ? "analytics"
            : target === "work"
              ? worker
              : target === "phone"
                ? null
                : (agent?.id ?? null);
      setActiveAgent(routed);
      note(
        "route",
        target === "chat"
          ? "General question"
          : target === "phone"
            ? "Phone"
            : `${AGENTS.find((a) => a.id === routed)?.name} agent`,
      );

      // Hand a request to the browser or computer agent and show what comes back.
      const dispatch = async (to: Worker): Promise<string | null> => {
        const sessionId = works[to]?.session_id ?? crypto.randomUUID().replace(/-/g, "");
        working.current = { worker: to, id: sessionId };
        setTab(to);
        setActiveAgent(to);
        const next = await postJson<BrowseReply>(WORKERS[to].url, { message: english, session_id: sessionId });
        working.current = null;
        if (id !== runId.current) return null;
        setWorks((all) => ({ ...all, [to]: next }));
        setWorkSteps((all) => ({ ...all, [to]: [...all[to], ...next.steps].slice(-80) }));
        next.steps.forEach((step) => note("result", step));
        return next.reply;
      };

      // Run
      setStage(1);
      let out: string;
      try {
        if (target === "phone" && callAsk && !callWho) {
          // The answer to "Call Rahul on 98...?". Only a clear yes starts the call.
          setCallAsk(null);
          if (SAID_YES.test(english) && !SAID_NO.test(english)) {
            const started = await postJson<{ message: string }>("/api/phone/call", { number: callAsk.number });
            if (id !== runId.current) return;
            out = started.message;
            note("result", `Calling ${callAsk.name || callAsk.number}`);
          } else {
            out = "Okay, I will not call.";
          }
        } else if (target === "phone") {
          const who = await postJson<PhoneState & { name: string; number: string }>("/api/phone/resolve", {
            who: callWho ?? "",
          });
          if (id !== runId.current) return;
          setPhone((p) => (p ? { ...p, ready: who.ready, message: who.message, checked: who.checked } : p));
          if (!who.ready) {
            setCallAsk(null);
            out = `I cannot call yet. ${who.message}`;
          } else {
            setCallAsk({ name: who.name, number: who.number });
            out = who.name ? `Call ${who.name} on ${who.number}?` : `Call ${who.number}?`;
          }
        } else if (target === "none") {
          out = `The ${agent?.name} agent is not connected yet.`;
        } else if (target === "work") {
          const said = await dispatch(worker);
          if (said === null) return;
          out = said;
        } else if (target === "video" && !video?.video) {
          setTab("video");
          setView("results");
          out = "Upload a video first. I have opened the Video tab for you.";
        } else if (target === "video" && video) {
          setTab("video");
          videoBusy.current = video.session_id;
          const liveId = crypto.randomUUID().replace(/-/g, "");
          setWatching({ id: liveId, tab: "video" });
          setView("results");
          let next: VideoReply;
          try {
            next = await postJson<VideoReply>("/api/video", { message: english, session_id: video.session_id, live_id: liveId });
          } finally {
            setWatching((w) => (w?.id === liveId ? null : w));
          }
          videoBusy.current = null;
          if (id !== runId.current) return;
          setVideo(next);
          setVideoAsk(next.question);
          next.steps.forEach((step) => note("result", step));
          out = next.reply;
        } else if (target === "site") {
          const picture = image?.data ?? reference?.data ?? null;
          // Shown while it is being made: open the tab now and follow the request.
          const liveId = crypto.randomUUID().replace(/-/g, "");
          setWatching({ id: liveId, tab: "site" });
          setTab("site");
          setView("results");
          let next: SiteReply;
          try {
            next = await postJson<SiteReply>("/api/site", {
              instruction: english,
              site_id: siteId,
              image: picture,
              drop_image: dropReference.current && !picture,
              live_id: liveId,
            });
          } finally {
            setWatching((w) => (w?.id === liveId ? null : w));
          }
          if (id !== runId.current) return;
          dropReference.current = false;
          setSiteId(next.site_id);
          if (picture) setReference((r) => (r ? { ...r, data: null } : r)); // the backend keeps it now
          setTab("site");
          if (next.html === null) {
            out = next.question ?? "Tell me more about the site you want.";
            setSiteAsk(out);
            note("result", "Website builder needs more detail");
          } else {
            setSiteAsk(null);
            setSite({ site_id: next.site_id, html: next.html });
            out = next.note ?? (site ? "Updated. The new preview is in the Output panel." : "Your site is ready in the Output panel.");
            note("result", `Website ${site ? "updated" : "built"}`);
          }
        } else if (target === "data" && !dataset) {
          out = "Upload a dataset first, then ask me about it.";
        } else if (target === "data" && dataset) {
          const next = await postJson<Answer>("/api/ask", {
            dataset_id: dataset.dataset_id,
            question: english,
          });
          if (id !== runId.current) return;
          setAnswer(next);
          setTab("answer");
          out = next.explanation || "Done. The result is in the Output panel.";
          note(
            "result",
            next.table ? `${next.table.total} rows in ${next.seconds.toFixed(2)} s` : "Answered without a query",
          );
        } else {
          // General questions go to the chat agent, which hands over to research by itself
          // when it needs live information. A request that asks for research goes straight there.
          const direct = agent?.id === "research";
          const chat = await postJson<ChatReply>(
            direct ? "/api/research" : "/api/chat",
            direct ? { question: english, chat_id: chatId.current } : { message: english, chat_id: chatId.current },
          );
          if (id !== runId.current) return;
          chatId.current = chat.chat_id;
          out = chat.reply;
          if (chat.handoff) {
            // It is something to do, not to answer: pass it on to the agent that does it.
            note("route", `${AGENTS.find((a) => a.id === chat.handoff)?.name} agent`);
            const said = await dispatch(chat.handoff);
            if (said === null) return;
            out = said;
          } else if (chat.research) {
            const r = chat.research;
            setFound({ ...r, question: text });
            setTab("research");
            setActiveAgent("research");
            note(
              "result",
              `Research: ${r.searches} ${r.searches === 1 ? "search" : "searches"}, ${r.pages_read} pages read, ${r.seconds.toFixed(0)} s`,
            );
          }
        }
      } catch (e) {
        working.current = null;
        videoBusy.current = null;
        if (id !== runId.current) return;
        out = e instanceof Error ? e.message : "Something went wrong.";
        note("fault", out);
      }

      // Reply, in the language the request was spoken in
      setStage(2);
      const shown = spoken === "en" ? out : await translateText(out, spoken);
      if (id !== runId.current) return;
      setReply(shown);
      note("reply", shown);
      setStage(3);

      if (!speak) {
        setPhase("idle");
        return;
      }
      setPhase("speaking");
      void sayAloud(shown, spoken, {
        onLevel: (level, spectrum) => {
          if (id === runId.current) setLevel(level, spectrum);
        },
        onEnd: () => {
          if (id !== runId.current) return;
          setLevel(0);
          setPhase("idle");
        },
      });
    },
    [dataset, site, siteId, siteAsk, reference, works, callAsk, tab, speak, note, setLevel, video, videoAsk],
  );

  /* A reference image for the website builder. If the builder is waiting for one, it builds
     straight away; otherwise the image goes with the next website request. */
  const attach = useCallback(
    async (file: File) => {
      try {
        const next = await readReference(file);
        setReference(next);
        dropReference.current = false;
        setTab("site");
        note("file", `Reference image: ${file.name}`);
        if (siteAsk && phaseRef.current !== "working") {
          void run("Use the attached image as the reference.", undefined, next);
        }
      } catch (e) {
        note("fault", e instanceof Error ? e.message : "That image could not be read.");
      }
    },
    [note, run, siteAsk],
  );
  const detach = useCallback(() => {
    setReference(null);
    dropReference.current = true;
  }, []);
  /* Show the page in a browser tab of its own. The tab holds a small wrapper page with the
     site inside the same kind of sandboxed frame as the preview here, so scripts in a
     generated or copied page still cannot reach this console or its data. */
  const openInTab = useCallback(() => {
    if (!site) return;
    const inner = site.html.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
    const page =
      '<!DOCTYPE html><html><head><meta charset="utf-8"><title>VISION preview</title>' +
      "<style>html,body{margin:0;height:100%}iframe{display:block;border:0;width:100%;height:100%}</style></head>" +
      `<body><iframe title="Website preview" sandbox="allow-scripts" srcdoc="${inner}"></iframe></body></html>`;
    const url = URL.createObjectURL(new Blob([page], { type: "text/html" }));
    if (!window.open(url, "_blank")) {
      URL.revokeObjectURL(url);
      note("fault", "The browser blocked the new tab. Allow pop-ups for this site.");
    }
  }, [site, note]);
  const newSite = useCallback(() => {
    setSite(null);
    setSiteId(null);
    setSiteAsk(null);
    setReference(null);
    dropReference.current = false;
  }, []);

  const onFinal = useCallback(
    (text: string, heard?: Heard) => {
      if (text) {
        // The backend speech model was not used, so the words came from the browser in the
        // chosen language. Mark them as that language so the reply comes back in it too.
        const code = speechLang.split("-")[0];
        const said = heard ?? (code && code !== "en" ? { text, english: text, language: code } : undefined);
        void run(text, said);
        return;
      }
      setPhase("idle");
      setReply("I did not catch that. Hold and try again, or type your request.");
    },
    [run, speechLang],
  );

  const onFrame = useCallback(
    (level: number, spectrum: Uint8Array) => setLevel(level, spectrum),
    [setLevel],
  );
  const voice = useVoice({ lang: lang ?? (speechLang || undefined), serverLang: speechLang || undefined, onFrame, onFinal });
  const { start, stop, error: micError } = voice;

  const begin = useCallback(() => {
    if (phaseRef.current === "working" || phaseRef.current === "listening") return;
    setHandsFree(false);
    runId.current++;
    stopSpeaking();
    setReply("");
    setQuery("");
    setStage(-1);
    setPhase("listening");
    void start();
  }, [start]);

  const end = useCallback(() => {
    if (phaseRef.current === "listening") stop();
  }, [stop]);

  /* "Hey Vision" was heard. With a request in the same breath, run it; with the phrase
     alone, start listening as if the key were held. */
  const wakeUp = useCallback(
    (heard?: Heard) => {
      if (phaseRef.current !== "idle") return;
      note("route", "Heard Hey Vision");
      if (heard?.text) {
        void run(heard.text, heard);
        return;
      }
      begin();
      setHandsFree(true);
    },
    [begin, note, run],
  );
  /* What the wake listener heard that was not the phrase, shown briefly so it is clear
     the microphone works and what the phrase was taken for. */
  const [wakeOther, setWakeOther] = useState("");
  useEffect(() => {
    if (!wakeOther) return;
    const timer = window.setTimeout(() => setWakeOther(""), 6000);
    return () => window.clearTimeout(timer);
  }, [wakeOther]);
  const wakeShow = useMemo(
    () => ({
      // The orb moves with your voice while it waits for the phrase.
      onLevel: (level: number) => {
        if (phaseRef.current === "idle") setLevel(level);
      },
      onOther: (said: string) => setWakeOther(said.length > 60 ? `${said.slice(0, 60)}…` : said),
    }),
    [setLevel],
  );
  const wakeState = useWake(wake, phase !== "idle", wakeUp, speechLang, wakeShow);

  useEffect(() => {
    try {
      window.localStorage.setItem("vision-console-wake", wake ? "on" : "off");
    } catch {
      /* not saved; nothing else to do */
    }
  }, [wake]);

  /* Nobody is holding a key after the wake word, so stop when the speaker goes quiet. */
  const heardRef = useRef("");
  useEffect(() => {
    heardRef.current = `${voice.finalText} ${voice.interimText}`.trim();
  });
  useEffect(() => {
    if (phase !== "listening" || !handsFree) return;
    const QUIET = 1000; // ms of silence after speech that ends the request
    const NOTHING = 7000; // ms to wait for the first word
    const LONGEST = 30000;
    const began = performance.now();
    let spoke = false;
    let active = began;
    let floor = 1; // quietest level seen: the room's own noise
    let words = "";
    const timer = window.setInterval(() => {
      const now = performance.now();
      const age = now - began;
      const level = levelRef.current;
      // The first half second holds the start chime; a level of zero means no audio yet.
      if (age > 500 && level > 0.002) floor = Math.min(floor, level);
      const loud = age > 500 && level > Math.max(0.04, floor * 2.2); // low, for quiet laptop microphones
      const text = heardRef.current;
      if (loud || text !== words) {
        words = text;
        spoke = true;
        active = now;
      }
      if ((spoke && now - active > QUIET) || (!spoke && age > NOTHING) || age > LONGEST) end();
    }, 100);
    return () => window.clearInterval(timer);
  }, [phase, handsFree, end]);

  const cancel = useCallback(() => {
    if (working.current) {
      // These agents run on the backend; tell the one in flight to stop before its next step.
      const { worker, id } = working.current;
      void postJson(`${WORKERS[worker].url}/stop`, { session_id: id }).catch(() => undefined);
      working.current = null;
    }
    if (videoBusy.current) {
      void postJson("/api/video/stop", { session_id: videoBusy.current }).catch(() => undefined);
      videoBusy.current = null;
    }
    runId.current++;
    setWatching(null);
    stopSpeaking();
    stop();
    setLevel(0);
    setStage(-1);
    setPhase("idle");
  }, [stop, setLevel]);

  useEffect(() => {
    if (!micError) return;
    const message =
      micError === "no-mic"
        ? "No microphone found. Type your request instead."
        : "The microphone is blocked for this site. Allow it in the address bar, or type your request.";
    setReply(message);
    note("fault", message);
    setPhase("idle");
  }, [micError, note]);

  /* Hold Space anywhere to talk. Esc cancels or closes the full-size preview. */
  useEffect(() => {
    const allowed = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return true;
      if (target.closest("input, textarea, select, [contenteditable='true'], [tabindex='0']")) return false;
      if (target.closest("button, a") && !target.closest("[data-talk]")) return false;
      return true;
    };
    const down = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (document.fullscreenElement) return; // Escape leaves the full-screen preview
        if (phaseRef.current !== "idle") cancel();
        return;
      }
      if (e.code !== "Space" || !allowed(e.target)) return;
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
  }, [begin, end, cancel]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || phase === "working") return;
    setDraft("");
    void run(text);
  };

  /* Go to Results when there is something new there, and to Phone when a call is
     waiting for a yes there. */
  useEffect(() => {
    if (answer || site || siteAsk || found || works.browser || works.computer || video) setView("results");
  }, [answer, site, siteAsk, found, works, video]);
  useEffect(() => {
    if (callAsk) setView("agents");
  }, [callAsk]);

  /* ---------- What the screen says ---------- */

  const agentName = AGENTS.find((a) => a.id === activeAgent)?.name;
  const heardNow = `${voice.finalText} ${voice.interimText}`.trim();
  const stateLine =
    phase === "listening"
      ? voice.transcribing
        ? "Understanding what you said"
        : "Listening"
      : phase === "working"
        ? agentName
          ? `Working with the ${agentName} agent`
          : "Working"
        : phase === "speaking"
          ? "Answering"
          : link.online === false
            ? "Backend offline"
            : "Standing by";
  const shownQuery = phase === "listening" ? heardNow : query;
  const mic =
    micError === "mic-blocked" ? "Blocked" : micError === "no-mic" ? "Not found" : phase === "listening" ? "Live" : "Ready";

  const asked = log.filter((entry) => entry.kind === "heard" || entry.kind === "typed").length;
  const faults = log.filter((entry) => entry.kind === "fault").length;
  const reliability = asked ? Math.round((1 - Math.min(faults, asked) / asked) * 100) : 100;
  // The three health tiles on the home screen. `fill` is how much of the ring is lit.
  const stats = [
    {
      name: "Performance",
      title: "Processor headroom on this PC: 100 minus the CPU load",
      icon: "M13 2L4 14h6l-1 8 9-12h-6z",
      value: sys ? `${Math.round(100 - sys.cpu)}%` : "—",
      fill: sys ? 100 - sys.cpu : 0,
      status: !sys ? "Offline" : sys.cpu < 40 ? "Smooth" : sys.cpu < 75 ? "Busy" : "Heavy load",
      tone: !sys ? "off" : sys.cpu < 75 ? "blue" : "warn",
    },
    {
      name: "Response",
      title: "How long the backend takes to answer a health check",
      icon: "M12 7.500V12l3 2M12 3.500a8.500 8.500 0 1 0 0 17 8.500 8.500 0 0 0 0-17z",
      value: link.online && link.ms !== null ? `${link.ms}ms` : "—",
      fill: link.online && link.ms !== null ? Math.max(8, 100 - link.ms / 5) : 0,
      status: !(link.online && link.ms !== null) ? "Offline" : link.ms < 150 ? "Fast" : link.ms < 500 ? "Okay" : "Slow",
      tone: !(link.online && link.ms !== null) ? "off" : link.ms < 500 ? "blue" : "warn",
    },
    {
      name: "Reliability",
      title: "Share of this session's requests that finished without a problem",
      icon: "M12 3l8 3v6c0 4.500-3.200 8-8 9-4.800-1-8-4.500-8-9V6zM9 12l2 2 4-4",
      value: `${reliability}%`,
      fill: reliability,
      status: asked ? `${asked - Math.min(faults, asked)} of ${asked} ok` : "No requests yet",
      tone: reliability >= 80 ? "good" : "warn",
    },
  ];
  // The processor's load over the last minute, as a line across a 100 by 30 box.
  const area = cpuPast.length
    ? cpuPast.map((v, i) => `${i ? "L" : "M"}${((i / Math.max(1, cpuPast.length - 1)) * 100).toFixed(1)} ${(28 - (v / 100) * 26).toFixed(1)}`).join(" ")
    : "M0 28 L100 28";

  /* Pieces that appear in more than one layout. */
  const stagesEl = (
    <ol className="hud-stages" aria-label="Progress of this request">
      {STAGES.map((name, i) => (
        <li key={name} className={stage > i ? "is-done" : stage === i ? "is-now" : undefined}>
          {name}
        </li>
      ))}
    </ol>
  );
  const talkEl = (
    <div className="hud-talk" aria-live="polite">
      <p className="hud-heard">
        {shownQuery ? `“${shownQuery}”` : "\u00a0"}
        {language && language !== "en" && phase !== "listening" ? ` (${language})` : ""}
      </p>
      <p className={`hud-reply ${reply ? "" : "is-empty"}`}>
        {(reply && <Typed text={reply} />) ||
          (phase === "listening"
            ? "Go ahead."
            : phase === "working"
              ? "One moment."
              : wake && wakeState === "on"
                ? wakeOther
                  ? `I heard “${wakeOther}”. Start with Hey Vision.`
                  : "Say Hey Vision, hold Space and speak, or type a request below."
                : "Hold Space and speak, or type a request below.")}
      </p>
    </div>
  );
  const formEl = (
    <form className="hud-command" onSubmit={submit}>
      <button
        type="button"
        className="hud-mic"
        data-talk
        aria-label="Hold to talk"
        aria-pressed={phase === "listening"}
        disabled={phase === "working"}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          begin();
        }}
        onPointerUp={end}
        onPointerCancel={end}
        onContextMenu={(e) => e.preventDefault()}
      >
        <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <rect x="9" y="3" width="6" height="11" rx="3" />
          <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
        </svg>
      </button>
      <label className="hud-sr" htmlFor="hud-input">
        Type a request
      </label>
      <input
        id="hud-input"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder="Type a request"
        autoComplete="off"
      />
      <button type="submit" className="hud-send" disabled={!draft.trim() || phase === "working"}>
        Send
      </button>
      {phase !== "idle" && (
        <button type="button" className="hud-cancel" onClick={cancel}>
          Cancel
        </button>
      )}
    </form>
  );
  const agentsEl = (
    <section className="hud-block" aria-labelledby="hud-agents">
      <h2 id="hud-agents">Agents</h2>
      <ul className="hud-agents">
        {AGENTS.filter((agent) => CONNECTED.has(agent.id)).map((agent) => (
          <li key={agent.id}>
            <button
              type="button"
              className={activeAgent === agent.id ? "is-active" : undefined}
              disabled={phase === "working" || phase === "listening"}
              title={`Try: ${agent.sample}`}
              onClick={() => void run(agent.sample)}
            >
              <span className="hud-pip" aria-hidden="true" />
              <span>{agent.name}</span>
              <span className="hud-status">Ready</span>
            </button>
          </li>
        ))}
      </ul>
      <p className="hud-hint hud-later">
        Not connected yet:{" "}
        {AGENTS.filter((agent) => !CONNECTED.has(agent.id))
          .map((agent) => agent.name)
          .join(", ")}
        .
      </p>
    </section>
  );

  /* Put a request in the box and move the cursor there, ready to send or change. */
  const offer = (text: string) => {
    setDraft(text);
    window.requestAnimationFrame(() => document.getElementById("hud-input")?.focus());
  };
  const building = watching?.tab === "site";
  const filled: Record<Tab, boolean> = {
    answer: Boolean(answer || dataset),
    evidence: Boolean(answer),
    site: Boolean(site || siteAsk || watching?.tab === "site"),
    video: Boolean(video?.video || videoAsk),
    browser: Boolean(works.browser),
    research: Boolean(found),
    computer: Boolean(works.computer),
  };
  const siteViewTabs = (
    <div className="deck-view-tabs" role="group" aria-label="How to look at the site">
      {(["preview", "code"] as const).map((v) => (
        <button key={v} type="button" className={siteView === v ? "is-active" : undefined} aria-pressed={siteView === v} onClick={() => setSiteView(v)}>
          {v === "preview" ? "Preview" : "Code"}
        </button>
      ))}
    </div>
  );
  const outputEl = (
    <section className="hud-block hud-output" aria-labelledby="hud-output">
      {/* A band of light crosses the panel once whenever new output arrives */}
      <span
        key={`${answer?.question ?? ""}${answer?.seconds ?? ""}${site?.html.length ?? ""}`}
        className={answer || site ? "hud-sheen" : undefined}
        aria-hidden="true"
      />
      <div className="hud-tabs">
        <h2 id="hud-output">Output</h2>
        {TABS.map((id) => (
          <button
            key={id}
            type="button"
            aria-pressed={tab === id}
            className={tab === id ? "is-active" : undefined}
            onClick={() => setTab(id)}
          >
            <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d={TAB_INFO[id].icon} />
            </svg>
            {TAB_NAMES[id]}
            {filled[id] && <i className="deck-has" title="Has something to show" />}
          </button>
        ))}
      </div>

      <div className="hud-pane">
        {!filled[tab] && (
          <div className="deck-empty">
            <span className="deck-empty-icon" aria-hidden="true">
              <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                <path d={TAB_INFO[tab].icon} />
              </svg>
            </span>
            <h3>{TAB_INFO[tab].title}</h3>
            <p>{TAB_INFO[tab].about}</p>
            {TAB_INFO[tab].tries.length > 0 && (
              <ul className="deck-tries" aria-label="Things to try">
                {TAB_INFO[tab].tries.map((text) => (
                  <li key={text}>
                    <button type="button" onClick={() => offer(text)}>
                      {text}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {tab === "answer" &&
          (answer ? (
            <>
              <p className="hud-explain">{answer.explanation}</p>
              {answer.table === null ? (
                <p className="hud-hint">Answered without running a query.</p>
              ) : answer.table.rows.length === 0 ? (
                <p className="hud-hint">The query matched no rows.</p>
              ) : (
                <>
                  <Bars key={answer.question + answer.seconds} table={answer.table} />
                  <DataTable table={answer.table} caption="Result" />
                </>
              )}
            </>
          ) : dataset ? (
            <DataTable table={dataset.preview} caption="First rows of the file" />
          ) : null)}

        {tab === "evidence" &&
          (answer ? (
            <>
              {answer.sql ? (
                <pre className="hud-sql">{answer.sql}</pre>
              ) : (
                <p className="hud-hint">No query was run for this answer.</p>
              )}
              <dl className="hud-facts">
                <div>
                  <dt>Source</dt>
                  <dd className="hud-wrap">{answer.source}</dd>
                </div>
                <div>
                  <dt>Assumptions</dt>
                  <dd>{answer.assumptions || "None stated"}</dd>
                </div>
                <div>
                  <dt>Time taken</dt>
                  <dd>{answer.seconds.toFixed(2)} s</dd>
                </div>
              </dl>
            </>
          ) : null)}

        {tab === "research" &&
          (found ? (
            <>
              <p className="hud-hint">“{found.question}”</p>
              <p className="hud-explain">{found.spoken}</p>
              <dl className="hud-facts">
                {found.confidence && (
                  <div>
                    <dt>Confidence</dt>
                    <dd>{found.confidence}</dd>
                  </div>
                )}
                {found.depth && (
                  <div>
                    <dt>Depth</dt>
                    <dd>{found.depth}</dd>
                  </div>
                )}
                <div>
                  <dt>Work done</dt>
                  <dd>
                    {found.searches} {found.searches === 1 ? "search" : "searches"}, {found.pages_read}{" "}
                    {found.pages_read === 1 ? "page" : "pages"} read in full, {found.seconds.toFixed(0)} s
                  </dd>
                </div>
              </dl>
              {found.details && <p className="hud-details">{found.details}</p>}
              {found.sources.length > 0 && (
                <ol className="hud-sources">
                  {found.sources.map((source) => (
                    <li key={source.url}>
                      <span className="hud-kind">{SOURCE_USE[source.used]}</span>
                      <a href={source.url} target="_blank" rel="noopener noreferrer">
                        {source.title}
                      </a>
                    </li>
                  ))}
                </ol>
              )}
            </>
          ) : null)}

        {(tab === "browser" || tab === "computer") &&
          (works[tab] ? (
            <>
              {works[tab].page && (
                <dl className="hud-facts">
                  <div>
                    <dt>Page</dt>
                    <dd className="hud-wrap">{works[tab].page.title || works[tab].page.url}</dd>
                  </div>
                  <div>
                    <dt>Address</dt>
                    <dd className="hud-wrap">{works[tab].page.url}</dd>
                  </div>
                </dl>
              )}
              <p className={works[tab].waiting ? "hud-ask" : "hud-explain"}>{works[tab].reply}</p>
              {works[tab].waiting === "confirm" && works[tab].detail && (
                <pre className="hud-sql">{works[tab].detail}</pre>
              )}
              {works[tab].waiting === "confirm" && (
                <div className="hud-row">
                  <button
                    type="button"
                    className="hud-button"
                    disabled={phase === "working"}
                    onClick={() => void run(WORKERS[tab].yesSay)}
                  >
                    {WORKERS[tab].yes}
                  </button>
                  <button
                    type="button"
                    className="hud-button is-quiet"
                    disabled={phase === "working"}
                    onClick={() => void run(WORKERS[tab].noSay)}
                  >
                    {WORKERS[tab].no}
                  </button>
                </div>
              )}
              {works[tab].waiting === "question" && (
                <p className="hud-hint">
                  Answer by voice or in the box below.
                  {tab === "browser" ? " If it asked you to log in, do that in the browser window first." : ""}
                </p>
              )}
              {workSteps[tab].length > 0 && (
                <ol className="hud-steps">
                  {workSteps[tab].map((step, i) => (
                    <li key={i}>{step}</li>
                  ))}
                </ol>
              )}
              <div className="hud-row">
                <button
                  type="button"
                  className="hud-button is-quiet"
                  disabled={phase === "working"}
                  onClick={() => {
                    setWorks((all) => ({ ...all, [tab]: null }));
                    setWorkSteps((all) => ({ ...all, [tab]: [] }));
                  }}
                >
                  Start over
                </button>
              </div>
            </>
          ) : null)}

        {tab === "video" && (
          <>
            <input
              ref={videoInput}
              type="file"
              accept="video/*,.mkv"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void addVideo(file);
                e.target.value = "";
              }}
            />
            {videoAsk && <p className="hud-ask">{videoAsk}</p>}
            {watching?.tab === "video" && (
              <div className="deck-sending deck-live-video" role="status">
                <strong>
                  {live.stage || "Working on the video"}
                  {live.percent !== null && live.percent > 0 ? ` · ${live.percent}%` : ""}
                </strong>
                <span className={live.percent ? undefined : "is-busy"}>
                  <i style={{ width: `${live.percent || 100}%` }} />
                </span>
                {live.steps.length > 0 && <small>Done so far: {live.steps.join(" · ")}</small>}
              </div>
            )}
            {video?.video ? (
              <>
                {/* the address changes with every edit, which makes the player load the new file */}
                <video className="hud-frame hud-video" key={video.video.url} src={video.video.url} controls playsInline />
                <dl className="hud-facts">
                  <div>
                    <dt>Length</dt>
                    <dd>
                      {video.video.seconds.toFixed(1)} s, {video.video.width} × {video.video.height},{" "}
                      {(video.video.bytes / 1e6).toFixed(1)} MB{video.video.audio ? "" : ", no sound"}
                    </dd>
                  </div>
                  {video.extras.length > 0 && (
                    <div>
                      <dt>Waiting to join</dt>
                      <dd className="hud-wrap">{video.extras.join(", ")}</dd>
                    </div>
                  )}
                </dl>
                {video.edits.length > 0 && (
                  <ol className="hud-steps">
                    {video.edits.map((edit, i) => (
                      <li key={i}>{edit}</li>
                    ))}
                  </ol>
                )}
              </>
            ) : null}
            {videoLoading ? (
              <div className="deck-sending" role="status">
                <strong>
                  {videoSent < 1
                    ? `Uploading ${Math.round(videoSent * 100)}%`
                    : `${prep.stage || "Preparing the video"}${prep.percent !== null ? ` ${prep.percent}%` : ""}`}
                </strong>
                <span className={videoSent < 1 || prep.percent !== null ? undefined : "is-busy"}>
                  <i style={{ width: `${videoSent < 1 ? Math.round(videoSent * 100) : (prep.percent ?? 100)}%` }} />
                </span>
              </div>
            ) : (
              !video?.video && (
                <button type="button" className="deck-dropzone" disabled={phase === "working"} onClick={() => videoInput.current?.click()}>
                  <svg aria-hidden="true" width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 16V4M7 9l5-5 5 5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" />
                  </svg>
                  <strong>Drag a video here</strong>
                  <span>or click to choose one from your PC</span>
                </button>
              )
            )}
            <div className="hud-row">
              {video?.video && (
                <button
                  type="button"
                  className="hud-button is-quiet"
                  disabled={videoLoading || phase === "working"}
                  onClick={() => videoInput.current?.click()}
                >
                  Add another clip
                </button>
              )}
              {video?.video && (
                <a className="hud-button" href={`${video.video.url}?download=true`} download>
                  Download video
                </a>
              )}
              {video?.exports.map((file) => (
                <a key={file.name} className="hud-button is-quiet" href={`${file.url}?download=true`} download>
                  Download {file.kind.toUpperCase()}
                </a>
              ))}
              {video?.can_undo && (
                <button
                  type="button"
                  className="hud-button is-quiet"
                  disabled={phase === "working" || phase === "listening"}
                  onClick={() => void run("Undo the last edit")}
                >
                  Undo
                </button>
              )}
              {video?.video && (
                <button
                  type="button"
                  className="hud-button is-quiet"
                  disabled={phase === "working"}
                  onClick={() => {
                    setVideo(null);
                    setVideoAsk(null);
                  }}
                >
                  Start a new video
                </button>
              )}
            </div>
          </>
        )}

        {tab === "site" && (
          <div className="hud-ref">
            <input
              ref={imageInput}
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void attach(file);
                e.target.value = "";
              }}
            />
            {siteAsk && <p className="hud-ask">{siteAsk}</p>}
            <div className="hud-row">
              <button
                type="button"
                className={`hud-button ${siteAsk ? "" : "is-quiet"}`}
                disabled={phase === "working"}
                onClick={() => imageInput.current?.click()}
              >
                {reference ? "Change the reference image" : "Add a reference image"}
              </button>
              {reference && (
                <button type="button" className="hud-button is-quiet" onClick={detach}>
                  Remove it
                </button>
              )}
            </div>
            {reference && (
              <p className="hud-hint hud-wrap">
                Reference: {reference.name}
                {reference.data ? ". It goes with your next website request." : ""}
              </p>
            )}
          </div>
        )}

        {tab === "site" && building && (
          <PreviewBox
            lead={siteViewTabs}
            status={
              <p className="deck-view-status is-live" role="status">
                <i aria-hidden="true" />
                {live.mode === "write" ? writingWhat(pageIn(live.code)) : live.stage || "Starting"}
                {live.mode === "write" && live.code.length > 0 && ` · ${(live.code.length / 1000).toFixed(1)} KB written`}
                {live.mode !== "write" && live.percent !== null && ` · ${live.percent}%`}
              </p>
            }
          >
            <div className={`deck-stage${siteView === "preview" ? "" : " is-hidden"}`}>
              <LiveFrame key={watching?.id} live={live} base={site?.html ?? null} title="Preview of the website while it is being made" />
            </div>
            {siteView === "code" && (
              <CodeView code={live.code} growing />
            )}
          </PreviewBox>
        )}
        {tab === "site" &&
          !building &&
          (site ? (
            <>
              {/* sandbox without allow-same-origin: generated scripts cannot touch this page */}
              <PreviewBox
                lead={siteViewTabs}
                status={<p className="deck-view-status">{(site.html.length / 1000).toFixed(site.html.length < 100_000 ? 1 : 0)} KB</p>}
                extra={
                  <button type="button" onClick={openInTab}>
                    Open in new tab
                  </button>
                }
              >
                {siteView === "preview" ? (
                  <iframe className="hud-frame" title="Preview of the generated website" sandbox="allow-scripts" srcDoc={site.html} />
                ) : (
                  <CodeView code={site.html} growing={false} />
                )}
              </PreviewBox>
              <div className="hud-row">
                <button type="button" className="hud-button is-quiet" onClick={newSite}>
                  Start a new site
                </button>
              </div>
            </>
          ) : null)}
      </div>
    </section>
  );
  const logEl = (
    <section className="hud-block hud-log" aria-labelledby="hud-log">
      <h2 id="hud-log">Activity</h2>
      <ol>
        {log.length === 0 && <li className="hud-hint">Nothing has happened yet in this session.</li>}
        {log.map((entry) => (
          <li key={entry.id} className={entry.kind === "fault" ? "is-fault" : undefined}>
            <time>{clockTime.format(entry.at)}</time>
            <span className="hud-kind">{entry.kind}</span>
            <span>{entry.text}</span>
          </li>
        ))}
        <li ref={logEnd} aria-hidden="true" />
      </ol>
    </section>
  );
  const sourceEl = (
    <section className="hud-block" aria-labelledby="hud-source">
      <h2 id="hud-source">Data source</h2>
      <input
        ref={fileInput}
        type="file"
        accept=".csv,.xlsx,.json"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void upload(file);
          e.target.value = "";
        }}
      />
      {dataset ? (
        <dl className="hud-facts">
          <div>
            <dt>File</dt>
            <dd className="hud-wrap">{dataset.source}</dd>
          </div>
          <div>
            <dt>Size</dt>
            <dd>
              {number.format(dataset.rows)} rows, {dataset.columns.length} columns
            </dd>
          </div>
        </dl>
      ) : (
        <p className="hud-hint">No file loaded. Upload a CSV, Excel or JSON file to ask about it.</p>
      )}
      <button
        type="button"
        className="hud-button"
        disabled={uploading}
        onClick={() => fileInput.current?.click()}
      >
        {uploading ? "Uploading" : dataset ? "Upload another file" : "Upload a file"}
      </button>
      {dataset && dataset.issues.length > 0 && (
        <details className="hud-notes">
          <summary>
            {dataset.issues.length} {dataset.issues.length === 1 ? "note" : "notes"} about this file
          </summary>
          <ul>
            {dataset.issues.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
  const phoneEl = (
    <section className="hud-block" aria-labelledby="hud-phone">
      <h2 id="hud-phone">Phone</h2>
      <dl className="hud-facts">
        <div>
          <dt>Calls</dt>
          <dd className={phone && phone.checked && !phone.ready ? "is-fault" : undefined}>
            {phone ? (phone.ready ? "Ready" : phone.checked ? "Not ready" : "Checking") : "Backend offline"}
          </dd>
        </div>
      </dl>
      {phone && <p className="hud-hint">{phone.message}</p>}
      {callAsk && (
        <div className="hud-ref hud-call">
          <p className="hud-ask">
            Call {callAsk.name ? `${callAsk.name} on ${callAsk.number}` : callAsk.number}?
          </p>
          <div className="hud-row">
            <button type="button" className="hud-button" disabled={phase === "working"} onClick={() => void run("Yes")}>
              Yes, call
            </button>
            <button type="button" className="hud-button is-quiet" disabled={phase === "working"} onClick={() => void run("No")}>
              No
            </button>
          </div>
        </div>
      )}
      {phone && Object.keys(phone.contacts).length > 0 && (
        <ul className="hud-contacts">
          {Object.entries(phone.contacts).map(([name, number]) => (
            <li key={name}>
              <span className="hud-wrap">
                {name} <span className="hud-status">{number}</span>
              </span>
              <button
                type="button"
                disabled={phase === "working" || phase === "listening"}
                onClick={() => void run(`Call ${name}`)}
              >
                Call
              </button>
              <button
                type="button"
                aria-label={`Remove ${name}`}
                onClick={() =>
                  void postJson<{ contacts: Record<string, string> }>("/api/phone/contacts/remove", { name })
                    .then((r) => setPhone((p) => (p ? { ...p, contacts: r.contacts } : p)))
                    .catch(() => undefined)
                }
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="hud-contact-form"
        onSubmit={(e) => {
          e.preventDefault();
          void postJson<{ contacts: Record<string, string> }>("/api/phone/contacts", {
            name: contactName,
            number: contactNumber,
          })
            .then((r) => {
              setPhone((p) => (p ? { ...p, contacts: r.contacts } : p));
              setContactName("");
              setContactNumber("");
            })
            .catch((err) => note("fault", err instanceof Error ? err.message : "Could not save the contact."));
        }}
      >
        <label className="hud-sr" htmlFor="hud-contact-name">
          Contact name
        </label>
        <input
          id="hud-contact-name"
          value={contactName}
          onChange={(e) => setContactName(e.target.value)}
          placeholder="Name"
          autoComplete="off"
        />
        <label className="hud-sr" htmlFor="hud-contact-number">
          Phone number
        </label>
        <input
          id="hud-contact-number"
          value={contactNumber}
          onChange={(e) => setContactNumber(e.target.value)}
          placeholder="Number"
          inputMode="tel"
          autoComplete="off"
        />
        <button type="submit" className="hud-button" disabled={!contactName.trim() || !contactNumber.trim()}>
          Add
        </button>
      </form>
    </section>
  );
  const voiceEl = (
    <section className="hud-block" aria-labelledby="dash-voice-set">
      <h2 id="dash-voice-set">Voice</h2>
      <div className="dash-set">
        <label className="hud-sr" htmlFor="hud-speech-lang">
          Language you speak in
        </label>
        <select
          id="hud-speech-lang"
          className="hud-chip"
          title="Language you speak in"
          value={speechLang}
          onChange={(e) => {
            setSpeechLang(e.target.value);
            try {
              window.localStorage.setItem("vision-console-speech", e.target.value);
            } catch {
              /* not saved; nothing else to do */
            }
          }}
        >
          {SPEECH_LANGS.map((l) => (
            <option key={l.code} value={l.code}>
              {l.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="hud-chip"
          aria-pressed={speak}
          onClick={() => {
            if (speak) stopSpeaking();
            setSpeak((on) => !on);
          }}
        >
          {speak ? "Voice on" : "Voice off"}
        </button>
        <button
          type="button"
          className="hud-chip"
          aria-pressed={wake}
          disabled={wakeState === "unsupported"}
          title={
            wakeState === "unsupported"
              ? "This browser cannot record from the microphone."
              : wakeState === "blocked"
                ? "The microphone is blocked for this site. Allow it in the address bar."
                : wakeState === "no-mic"
                  ? "No microphone found."
                  : wakeState === "offline"
                    ? "The backend speech model is not answering. Start the backend, or wait for the model to load."
                    : wake
                  ? "Listening for Hey Vision. The microphone stays open."
                  : "Say Hey Vision to start talking, without holding a key"
          }
          onClick={() => setWake((on) => !on)}
        >
          {wakeState === "blocked"
            ? "Wake: mic blocked"
            : wakeState === "no-mic"
              ? "Wake: no mic"
              : wakeState === "offline"
                ? "Wake: backend off"
                : wake
                  ? "Wake on"
                  : "Wake off"}
        </button>
        <button type="button" className="hud-chip" aria-pressed={sound} onClick={() => setSound((on) => !on)}>
          {sound ? "Sound on" : "Sound off"}
        </button>
      </div>
      <p className="hud-hint">
        The language you speak in, whether replies are read aloud, whether Hey Vision starts
        listening, and the interface sounds.
      </p>
    </section>
  );
  const linkEl = (
    <section className="hud-block" aria-labelledby="hud-link">
      <h2 id="hud-link">Connection</h2>
      <dl className="hud-facts">
        <div>
          <dt>Backend</dt>
          <dd className={link.online === false ? "is-fault" : undefined}>
            {link.online === null ? "Checking" : link.online ? `Online, ${link.ms} ms` : "Offline"}
          </dd>
        </div>
        {link.model && (
          <div>
            <dt>Model</dt>
            <dd>{link.model}</dd>
          </div>
        )}
        <div>
          <dt>Microphone</dt>
          <dd className={micError ? "is-fault" : undefined}>{mic}</dd>
        </div>
      </dl>
    </section>
  );

  return (
    <div
      className="hud is-dash is-deck"
      data-theme={theme}
      data-view={view}
      data-phase={phase}
      data-calm={calm}
      ref={rootRef}
      onDragEnter={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        dragDepth.current += 1;
        setDropping(true);
      }}
      onDragOver={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault(); // without this the browser opens the file instead
        e.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={(e) => {
        if (!hasFiles(e)) return;
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDropping(false);
      }}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        dragDepth.current = 0;
        setDropping(false);
        const file = e.dataTransfer.files[0];
        if (file) takeFile(file);
      }}
      onClickCapture={(e) => {
        const button = (e.target as HTMLElement).closest("button");
        if (button && !button.hasAttribute("data-talk")) sfx.tick();
      }}
    >
      {dropping && (
        <div className="deck-drop" aria-hidden="true">
          <div>
            <svg width="54" height="54" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 16V4M7 9l5-5 5 5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" />
            </svg>
            <strong>Drop to upload</strong>
            <span>A video to edit, an image to copy a design from, or a CSV, Excel or JSON file to analyse</span>
          </div>
        </div>
      )}
      {/* ---- Background: a still chart. Dot grid, a ring dial top right, arcs bottom left, a hex mesh and survey lines ---- */}
      <div className="deck-bg" aria-hidden="true">
        <div className="deck-base" />
        <div className="deck-dots" />
        <svg className="deck-plan" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice">
          <defs>
            <pattern id="deck-hex" width="42" height="72.750" patternUnits="userSpaceOnUse">
              <path d="M21 0l21 12.125v24.250L21 48.500 0 36.375v-24.250zM21 48.500v24.250M0 36.375l-21 12.125M42 36.375l21 12.125" />
            </pattern>
            <radialGradient id="deck-hex-fade" cx="0.5" cy="0.5" r="0.5">
              <stop offset="0" stopColor="#fff" />
              <stop offset="1" stopColor="#fff" stopOpacity="0" />
            </radialGradient>
            <mask id="deck-hex-mask">
              <rect x="860" y="470" width="640" height="520" fill="url(#deck-hex-fade)" />
            </mask>
          </defs>
          {/* hex mesh, bottom right */}
          <rect className="deck-plan-hex" x="860" y="470" width="640" height="520" fill="url(#deck-hex)" mask="url(#deck-hex-mask)" />
          {/* ring dial, top right */}
          <g transform="translate(1210 150)">
            <circle r="150" />
            <circle r="230" className="is-dash" />
            <circle r="320" />
            <circle r="322" className="is-ticks" />
            <circle r="430" className="is-dot" />
            <circle r="560" />
            <path className="is-bright" d="M-320 0A320 320 0 0 0-226.300 226.300M0 230A230 230 0 0 0 162.600 162.600" />
            <path d="M-600 0H600M0-200V620M-424 424L-106 106M106 106l318 318" />
          </g>
          {/* arcs, bottom left */}
          <g transform="translate(150 880)">
            <circle r="210" />
            <circle r="300" className="is-dash" />
            <circle r="302" className="is-ticks" />
            <circle r="420" />
            <path className="is-gold" d="M0-420A420 420 0 0 1 297-297" />
            <path d="M0 0L520-520M0 0V-560" />
          </g>
          {/* survey lines and frame marks */}
          <path d="M0 560H430M1010 560h430M0 300h210M1300 742h140M330 0v70M330 830v70M1090 0v46" />
          <path className="is-bright" d="M210 300l46-46h150M1300 742l-40 40h-170" />
          <path className="is-marks" d="M448 548v24M436 560h24M992 548v24M980 560h24M448 228v24M436 240h24M992 228v24M980 240h24M720 76v24M708 88h24M720 800v24M708 812h24" />
          <g className="deck-plan-text">
            <text x="1100" y="792">AXIS 045°</text>
            <text x="1100" y="40">SEC 04 · A</text>
          </g>
        </svg>
        <div className="deck-vignette" />
      </div>

      {/* ---- Top bar ---- */}
      <header className="deck-top">
        <div className="deck-brand">
          <span className="deck-logo">
            <Emblem size={40} />
          </span>
          <div>
            <strong>V.I.S.I.O.N.</strong>
            <span>Voice Intelligence System, In One Network</span>
          </div>
        </div>

        <div className="deck-status" role="status">
          <span className={`deck-pill ${link.online === false ? "is-off" : ""}`}>
            <i aria-hidden="true" />
            {link.online === null ? "Checking" : link.online ? "Online" : "Offline"}
          </span>
          <span className="deck-status-text">
            {link.online === false ? "Backend not reachable" : phase === "idle" ? "All Systems Operational" : stateLine}
          </span>
          <span className="deck-eq" aria-hidden="true">
            {Array.from({ length: 34 }, (_, i) => (
              <i key={i} style={{ animationDelay: `${-((i * 37) % 23) / 10}s`, height: `${28 + ((i * 53) % 72)}%` }} />
            ))}
          </span>
        </div>

        <div className="deck-clock">
          <time dateTime={now.toISOString()}>
            <span>{longDate.format(now)}</span>
            <strong>
              {clockTime.format(now)} <small>{ZONE}</small>
            </strong>
          </time>
          <button
            type="button"
            className="deck-icon"
            aria-pressed={!calm}
            title={calm ? "Turn the background motion back on" : "Calm the background motion"}
            onClick={() => setCalm((on) => !on)}
          >
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
              <circle cx="12" cy="12" r="3.6" />
              <path d="M12 3v2.200M12 18.800V21M3 12h2.200M18.800 12H21M5.600 5.600l1.600 1.600M16.800 16.800l1.600 1.600M5.600 18.400l1.600-1.600M16.800 7.200l1.600-1.600" />
            </svg>
          </button>
          <button type="button" className="deck-icon" title="Settings" aria-label="Settings" onClick={() => setView("settings")}>
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <path d={VIEWS.find((v) => v.id === "settings")?.icon} />
            </svg>
          </button>
          <button type="button" className="deck-avatar" title={`${userName}: open settings`} aria-label="Your settings" onClick={() => setView("settings")}>
            {userName.slice(0, 1).toUpperCase()}
            <i aria-hidden="true" className={link.online ? "is-on" : undefined} />
          </button>
        </div>
      </header>

      {/* ---- Left menu ---- */}
      <nav className="deck-side" aria-label="Sections">
        <ul className="deck-nav deck-glass">
          {VIEWS.map((item) => (
            <li key={item.id}>
              <button type="button" aria-current={view === item.id ? "page" : undefined} onClick={() => setView(item.id)}>
                <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                  <path d={item.icon} />
                </svg>
                <span>{item.name}</span>
                {item.id === "agents" && callAsk && <span className="dash-dot" aria-label="A call is waiting for your answer" />}
              </button>
            </li>
          ))}
        </ul>
        <div className="deck-unit deck-glass">
          <Suit />
          <strong>Vision v{VERSION}</strong>
          <span>Powered by Claude</span>
        </div>
      </nav>

      {view === "overview" ? (
        <main className="deck-home">
          {/* ---- Left column: greeting, three figures, live activity ---- */}
          <div className="deck-col is-left">
            <header className="deck-hello">
              <h1>
                Hello <em>{userName}</em>,
              </h1>
              <p>How can I help you today?</p>
              <blockquote>“Your personal AI assistant, always at your service.”</blockquote>
            </header>

            <ul className="deck-stats" aria-label="Health">
              {stats.map((stat) => (
                <li key={stat.name} className="deck-glass" data-tone={stat.tone} title={stat.title}>
                  <span className="deck-stat-ring">
                    <svg aria-hidden="true" viewBox="0 0 48 48">
                      <circle cx="24" cy="24" r="20" />
                      <circle cx="24" cy="24" r="20" strokeDasharray={`${(stat.fill / 100) * 125.700} 125.700`} />
                    </svg>
                    <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d={stat.icon} />
                    </svg>
                  </span>
                  <strong>{stat.value}</strong>
                  <span>{stat.name}</span>
                  <small>{stat.status}</small>
                </li>
              ))}
            </ul>

            <section className="deck-card deck-glass deck-live" aria-labelledby="deck-live">
              <div className="deck-card-head">
                <h2 id="deck-live">
                  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M2 12h4l3-8 4 16 3-8h6" />
                  </svg>
                  Live Activity
                  {log.length > 0 && <b className="deck-count">{log.length}</b>}
                </h2>
                {log.length > 0 ? (
                  <button type="button" className="deck-more" onClick={() => setView("memory")}>
                    View All <span aria-hidden="true">→</span>
                  </button>
                ) : (
                  <span className="deck-pill is-small">
                    <i aria-hidden="true" />
                    Live
                  </span>
                )}
              </div>
              {log.length === 0 ? (
                <div className="deck-live-empty">
                  <svg aria-hidden="true" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z" />
                  </svg>
                  <p>
                    <strong>No activity yet</strong>
                    What you say, what VISION does and any problems show up here.
                  </p>
                </div>
              ) : (
                <ol>
                  {log
                    .slice(-4)
                    .reverse()
                    .map((entry, i) => (
                      <li key={entry.id} data-kind={entry.kind} className={i === 0 ? "is-latest" : undefined}>
                        <i aria-hidden="true" />
                        <div>
                          <b>{KIND_NAMES[entry.kind]}</b>
                          <span title={entry.text}>{entry.text}</span>
                        </div>
                        <time>{ago(entry.at, now)}</time>
                      </li>
                    ))}
                </ol>
              )}
              <Signal level={levelRef} spectrum={spectrumRef} theme={theme} />
            </section>
          </div>

          {/* ---- Centre: the hologram, what was said, and the controls ---- */}
          <div className="deck-col is-mid">
            <div className="deck-holo">
              <Core level={levelRef} spectrum={spectrumRef} phase={phase} />
            </div>

            <div className="deck-say deck-glass" aria-live="polite">
              <span className="deck-logo is-small" aria-hidden="true">
                <Emblem size={34} />
              </span>
              <div>
                <strong>
                  {shownQuery
                    ? `“${shownQuery}”${language && language !== "en" && phase !== "listening" ? ` (${language})` : ""}`
                    : "I'm Vision — your AI assistant."}
                </strong>
                <p>
                  {(reply && <Typed text={reply} />) || (
                    <>
                      {phase === "listening"
                        ? "Go ahead, I'm listening."
                        : phase === "working"
                          ? "One moment."
                          : wakeOther && wake && wakeState === "on"
                            ? `I heard “${wakeOther}”. Start with Hey Vision.`
                            : "Ask me anything... or try a command!"}
                      <span className="hud-caret" aria-hidden="true" />
                    </>
                  )}
                </p>
              </div>
              {phase !== "idle" && stagesEl}
            </div>

            <div className="deck-ask">
              <div className="deck-mic">
                <button
                  type="button"
                  className="deck-orb"
                  data-talk
                  aria-label={phase === "listening" ? "Stop listening" : "Tap to speak"}
                  aria-pressed={phase === "listening"}
                  disabled={phase === "working"}
                  onClick={() => {
                    if (phase === "listening") end();
                    else {
                      begin();
                      setHandsFree(true);
                    }
                  }}
                >
                  <svg aria-hidden="true" width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
                    <rect x="9" y="3" width="6" height="11" rx="3" />
                    <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
                  </svg>
                </button>
                <span className={`deck-mic-state ${phase === "idle" && !(wake && wakeState === "on") ? "is-idle" : ""}`}>
                  <i aria-hidden="true" />
                  {phase === "listening"
                    ? "Listening..."
                    : phase === "working"
                      ? "Working..."
                      : phase === "speaking"
                        ? "Speaking..."
                        : wake && wakeState === "on"
                          ? "Say Hey Vision"
                          : "Tap or hold Space"}
                </span>
              </div>
              <div className="deck-ask-main">
              <form className="deck-input" onSubmit={submit}>
                <label className="hud-sr" htmlFor="hud-input">
                  Type your command
                </label>
                <input
                  id="hud-input"
                  ref={inputRef}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder="Type your command..."
                  autoComplete="off"
                />
                {phase !== "idle" && (
                  <button type="button" className="deck-cancel" onClick={cancel}>
                    Cancel
                  </button>
                )}
                <button type="submit" aria-label="Send" disabled={!draft.trim() || phase === "working"}>
                  <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M21.500 2.500L2.500 10l7 2.500 2.500 7zM9.500 12.500l4-4" />
                  </svg>
                </button>
              </form>
              <ul className="deck-tries is-line" aria-label="Things to try">
                {TRIES.map((text) => (
                  <li key={text}>
                    <button type="button" onClick={() => offer(text)}>
                      {text}
                    </button>
                  </li>
                ))}
              </ul>
              </div>
              <span className="deck-eq is-mini" aria-hidden="true">
                {[55, 100, 70, 40].map((h, i) => (
                  <i key={i} style={{ height: `${h}%`, animationDelay: `${-i * 0.3}s` }} />
                ))}
              </span>
            </div>
          </div>

          {/* ---- Right column: this PC, shortcuts, what is new ---- */}
          <div className="deck-col is-right">
            <section className="deck-card deck-glass" aria-labelledby="deck-monitor">
              <div className="deck-card-head">
                <h2 id="deck-monitor">
                  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M2 12h4l3-8 4 16 3-8h6" />
                  </svg>
                  System Monitor
                </h2>
              </div>
              <ul className="deck-gauges">
                {GAUGES.map((gauge) => {
                  const value = sys ? sys[gauge.id] : null;
                  return (
                    <li key={gauge.id} style={{ color: gauge.colour }}>
                      <svg aria-hidden="true" viewBox="0 0 64 64">
                        <circle cx="32" cy="32" r="27" className="deck-gauge-track" />
                        <circle
                          cx="32"
                          cy="32"
                          r="27"
                          className="deck-gauge-fill"
                          strokeDasharray={`${((value ?? 0) / 100) * 169.600} 169.600`}
                        />
                      </svg>
                      <span>{gauge.name}</span>
                      <strong>{value === null || value === undefined ? "--" : `${Math.round(value)}%`}</strong>
                    </li>
                  );
                })}
              </ul>
              <svg className="deck-area" aria-hidden="true" viewBox="0 0 100 30" preserveAspectRatio="none">
                <defs>
                  <linearGradient id="deck-area-fill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" stopColor="#1fb6ff" stopOpacity="0.55" />
                    <stop offset="1" stopColor="#1fb6ff" stopOpacity="0" />
                  </linearGradient>
                </defs>
                <path d={`${area} L100 30 L0 30 Z`} fill="url(#deck-area-fill)" />
                <path d={area} fill="none" stroke="#5cd0ff" strokeWidth="0.8" vectorEffect="non-scaling-stroke" />
              </svg>
              <p className="hud-sr">Processor load over the last minute.</p>
            </section>

            <section className="deck-card deck-glass" aria-labelledby="deck-quick">
              <div className="deck-card-head">
                <h2 id="deck-quick">
                  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M13 2L4 14h6l-1 8 9-12h-6z" />
                  </svg>
                  Quick Actions
                </h2>
                <button type="button" className="deck-more" onClick={() => setView("agents")}>
                  See All <span aria-hidden="true">→</span>
                </button>
              </div>
              <ul className="deck-quick">
                {QUICK.map((action) => (
                  <li key={action.id}>
                    <button
                      type="button"
                      onClick={() => {
                        if (action.view) setView(action.view);
                        if (action.draft) {
                          setDraft(action.draft);
                          inputRef.current?.focus();
                        }
                      }}
                    >
                      <QuickIcon id={action.id} />
                      <span>{action.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>

            <section className="deck-card deck-glass" aria-labelledby="deck-new">
              <div className="deck-card-head">
                <h2 id="deck-new">
                  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
                    <path d="M12 3l8 4.500v9L12 21l-8-4.500v-9zM12 12l8-4.500M12 12v9M12 12L4 7.500" />
                  </svg>
                  Recent Features
                </h2>
                <button type="button" className="deck-more" onClick={() => setView("about")}>
                  View All <span aria-hidden="true">→</span>
                </button>
              </div>
              <ul className="deck-features">
                {FEATURES.map((feature) => (
                  <li key={feature.tab}>
                    <button
                      type="button"
                      onClick={() => {
                        setTab(feature.tab);
                        setView("results");
                      }}
                    >
                      <span className="deck-thumb" aria-hidden="true">
                        <FeatureArt kind={feature.tab} />
                      </span>
                      <span className="deck-feature-text">
                        <strong>{feature.name}</strong>
                        <small>{feature.about}</small>
                      </span>
                      <span className="deck-go" aria-hidden="true">
                        ›
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        </main>
      ) : (
        <main className="deck-page">
          <header className="dash-head">
            <div>
              <h1>{VIEWS.find((v) => v.id === view)?.name}</h1>
              <p>{VIEWS.find((v) => v.id === view)?.about}</p>
            </div>
            <p className="hud-state" role="status">
              <span className="hud-lamp" aria-hidden="true" />
              {stateLine}
            </p>
          </header>

          <div className="dash-body">
            {view === "results" && outputEl}
            {view === "data" && sourceEl}
            {view === "memory" && logEl}
            {view === "agents" && (
              <>
                {agentsEl}
                {phoneEl}
              </>
            )}
            {view === "settings" && (
              <>
                <section className="hud-block" aria-labelledby="deck-you">
                  <h2 id="deck-you">You</h2>
                  <label className="hud-hint" htmlFor="deck-name">
                    The name VISION greets you with
                  </label>
                  <div className="dash-set">
                    <input
                      id="deck-name"
                      className="hud-chip"
                      value={userName}
                      maxLength={24}
                      autoComplete="off"
                      onChange={(e) => {
                        setUserName(e.target.value);
                        try {
                          window.localStorage.setItem("vision-console-name", e.target.value);
                        } catch {
                          /* not saved; nothing else to do */
                        }
                      }}
                    />
                  </div>
                </section>
                {voiceEl}
                {linkEl}
              </>
            )}
            {view === "about" && (
              <section className="hud-block" aria-labelledby="deck-about">
                <h2 id="deck-about">Vision v{VERSION}</h2>
                <p className="hud-explain">
                  A voice console for this PC, built on the Claude API. Speech to text runs on this machine.
                </p>
                <dl className="hud-facts deck-about">
                  {AGENTS.filter((agent) => CONNECTED.has(agent.id)).map((agent) => (
                    <div key={agent.id}>
                      <dt>{agent.name}</dt>
                      <dd>{agent.about}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            )}
          </div>

          <footer className="dash-foot">
            {stagesEl}
            {talkEl}
            {formEl}
          </footer>
        </main>
      )}

      <footer className="deck-foot" aria-hidden="true">
        <span>
          <b>/////</b> Dream it. Ask it. Build it.
        </span>
        <span>
          <b>/////</b> V.I.S.I.O.N. // v{VERSION} <Emblem size={18} />
        </span>
      </footer>

    </div>
  );
}
