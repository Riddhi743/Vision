import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { AGENTS, pickAgent } from "../vision/agents";
import { sayAloud, stopSpeaking, translateText } from "../vision/speech";
import { useVoice } from "../vision/useVoice";
import type { Heard } from "../vision/useVoice";
import Backdrop from "./Backdrop";
import { Callouts, Equalizer, Reticle, ScreenFx, Signal, Tapes, Wires } from "./Fx";
import * as sfx from "./sfx";
import Orb from "./Orb";
import type { OrbPhase } from "./Orb";
import { getJson, ping, postJson, readReference, uploadFile } from "./api";
import type { PhoneState } from "./api";
import type { Answer, BrowseReply, ChatReply, Dataset, Reference, Research, Site, SiteReply, Table } from "./api";
import "./hud.css";

/* ---------- Settings you are likely to change ---------- */

/** Agents with a working backend. The rest answer "not connected yet". */
const CONNECTED = new Set(["analytics", "website", "browser", "research", "computer"]);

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

const THEMES = [
  { id: "galaxy", name: "Galaxy" },
  { id: "arc", name: "Arc" },
  { id: "gold", name: "Gold" },
  { id: "jade", name: "Jade" },
] as const;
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

type Tab = "answer" | "evidence" | "site" | "browser" | "research" | "computer";
const TABS: Tab[] = ["answer", "evidence", "site", "browser", "research", "computer"];
const TAB_NAMES: Record<Tab, string> = {
  answer: "Answer",
  evidence: "Evidence",
  site: "Website",
  browser: "Browser",
  research: "Research",
  computer: "Computer",
};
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
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

function savedTheme(): ThemeId {
  try {
    const saved = window.localStorage.getItem("vision-console-theme");
    if (THEMES.some((t) => t.id === saved)) return saved as ThemeId;
  } catch {
    /* storage can be unavailable; the default theme is fine */
  }
  return "galaxy";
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
  const [flow, setFlow] = useState(() => {
    try {
      return window.localStorage.getItem("vision-console-flow") !== "off";
    } catch {
      return true;
    }
  });
  const [speechLang, setSpeechLang] = useState(() => {
    try {
      return window.localStorage.getItem("vision-console-speech") ?? "";
    } catch {
      return "";
    }
  });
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
  const [uploading, setUploading] = useState(false);
  const [tab, setTab] = useState<Tab>("answer");
  const [wide, setWide] = useState(false);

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
      let target: "none" | "site" | "data" | "chat" | "work" | "phone";
      let worker: Worker = "browser";
      const openTab: Worker | null = tab === "browser" || tab === "computer" ? tab : null;
      const callWho = CALL_REQUEST.exec(english)?.[1];
      // A yes or no to "Call Rahul?", or a new request to call someone.
      if (callAsk || callWho) target = "phone";
      // An answer to the builder's question, or a new reference image, goes back to the builder.
      else if (siteAsk || image) target = "site";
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
      else if (agent && !CONNECTED.has(agent.id)) target = "none";
      else if (agent?.id === "website" || (agent?.id !== "analytics" && tab === "site" && site))
        target = "site";
      else if (dataset || agent?.id === "analytics") target = "data";
      else target = "chat";
      const routed =
        target === "site"
          ? "website"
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
        } else if (target === "site") {
          const picture = image?.data ?? reference?.data ?? null;
          const next = await postJson<SiteReply>("/api/site", {
            instruction: english,
            site_id: siteId,
            image: picture,
            drop_image: dropReference.current && !picture,
          });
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
            out = site ? "Updated. The new preview is in the Output panel." : "Your site is ready in the Output panel.";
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
    [dataset, site, siteId, siteAsk, reference, works, callAsk, tab, speak, note, setLevel],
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
  const voice = useVoice({ lang: lang ?? (speechLang || undefined), onFrame, onFinal });
  const { start, stop, error: micError } = voice;

  const begin = useCallback(() => {
    if (phaseRef.current === "working" || phaseRef.current === "listening") return;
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

  const cancel = useCallback(() => {
    if (working.current) {
      // These agents run on the backend; tell the one in flight to stop before its next step.
      const { worker, id } = working.current;
      void postJson(`${WORKERS[worker].url}/stop`, { session_id: id }).catch(() => undefined);
      working.current = null;
    }
    runId.current++;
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
        if (wide) setWide(false);
        else if (phaseRef.current !== "idle") cancel();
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
  }, [begin, end, cancel, wide]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || phase === "working") return;
    setDraft("");
    void run(text);
  };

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

  return (
    <div
      className="hud"
      data-theme={theme}
      data-phase={phase}
      ref={rootRef}
      onClickCapture={(e) => {
        const button = (e.target as HTMLElement).closest("button");
        if (button && !button.hasAttribute("data-talk")) sfx.tick();
      }}
    >
      {/* ---- Background: nebula clouds and a starfield, behind the glass ---- */}
      <div className="hud-haze" aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
      </div>
      <Backdrop level={levelRef} phase={phase} theme={theme} />
      <ScreenFx />

      {/* ---- Top bar ---- */}
      <header className="hud-top">
        <div className="hud-brand">
          <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none">
            <circle cx="12" cy="12" r="10.5" stroke="currentColor" strokeWidth="1.5" />
            <circle cx="12" cy="12" r="4.5" fill="currentColor" />
          </svg>
          <span className="hud-name">Vision</span>
          <span className="hud-sub">Influnexus console</span>
        </div>

        <p className="hud-state" role="status">
          <span className="hud-lamp" aria-hidden="true" />
          {stateLine}
          <Equalizer />
        </p>

        <div className="hud-tools">
          <div className="hud-themes" role="radiogroup" aria-label="Colour theme">
            {THEMES.map((t) => (
              <button
                key={t.id}
                type="button"
                role="radio"
                aria-checked={theme === t.id}
                aria-label={t.name}
                title={t.name}
                className={`hud-swatch is-${t.id}`}
                onClick={() => setTheme(t.id)}
              />
            ))}
          </div>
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
          <button type="button" className="hud-chip" aria-pressed={flow} onClick={() => setFlow((on) => !on)}>
            {flow ? "Flow on" : "Flow off"}
          </button>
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
          <button type="button" className="hud-chip" aria-pressed={sound} onClick={() => setSound((on) => !on)}>
            {sound ? "Sound on" : "Sound off"}
          </button>
          <time className="hud-clock" dateTime={now.toISOString()}>
            {clockTime.format(now)}
          </time>
        </div>
      </header>

      {/* ---- Left rail ---- */}
      <aside className="hud-left">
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

        <section className="hud-block" aria-labelledby="hud-signal">
          <h2 id="hud-signal">Signal</h2>
          <Signal level={levelRef} spectrum={spectrumRef} theme={theme} />
          <p className="hud-hint">Loudness over the last six seconds, with the live spectrum behind it.</p>
        </section>
      </aside>

      {/* ---- Centre: the orb ---- */}
      <main className="hud-core">
        <div className="hud-stage">
          <Wires />
          <Tapes />
          <div className="hud-scope">
            <Reticle />
            <svg className="hud-rings" viewBox="0 0 400 400" aria-hidden="true">
              <g className="hud-ticks">
                {Array.from({ length: 72 }, (_, i) => (
                  <line
                    key={i}
                    x1="200"
                    y1={i % 6 === 0 ? 6 : 10}
                    x2="200"
                    y2="16"
                    transform={`rotate(${i * 5} 200 200)`}
                  />
                ))}
              </g>
              <circle className="hud-runner is-a" cx="200" cy="200" r="190" pathLength="360" />
              <circle className="hud-runner is-b" cx="200" cy="200" r="168" pathLength="360" />
              <circle className="hud-level-track" cx="200" cy="200" r="178" />
              <circle className="hud-level" cx="200" cy="200" r="178" pathLength="100" />
            </svg>
            <Orb level={levelRef} spectrum={spectrumRef} phase={phase} theme={theme} />
            <Callouts
              level={levelRef}
              spectrum={spectrumRef}
              link={link.online === false ? "Offline" : link.ms === null ? "--" : `${link.ms} ms`}
            />
          </div>
        </div>

        <ol className="hud-stages" aria-label="Progress of this request">
          {STAGES.map((name, i) => (
            <li key={name} className={stage > i ? "is-done" : stage === i ? "is-now" : undefined}>
              {name}
            </li>
          ))}
        </ol>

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
                  : "Hold Space and speak, or type a request below.")}
          </p>
        </div>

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
      </main>

      {/* ---- Right rail ---- */}
      <aside className="hud-right">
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
                {TAB_NAMES[id]}
              </button>
            ))}
          </div>

          <div className="hud-pane">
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
              ) : (
                <p className="hud-hint">Answers appear here. Upload a file on the left, then ask about it.</p>
              ))}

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
              ) : (
                <p className="hud-hint">The query, source and assumptions behind each answer appear here.</p>
              ))}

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
              ) : (
                <p className="hud-hint">
                  Ask about something current or say “research” and the findings, how sure it is, and its
                  sources appear here. Try “Is it true that we only use ten percent of our brain?”
                </p>
              ))}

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
              ) : (
                <p className="hud-hint">{WORKERS[tab].empty}</p>
              ))}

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

            {tab === "site" &&
              (site ? (
                <>
                  {/* sandbox without allow-same-origin: generated scripts cannot touch this page */}
                  <iframe className="hud-frame" title="Preview of the generated website" sandbox="allow-scripts" srcDoc={site.html} />
                  <div className="hud-row">
                    <button type="button" className="hud-button" onClick={() => setWide(true)}>
                      View full size
                    </button>
                    <button type="button" className="hud-button is-quiet" onClick={newSite}>
                      Start a new site
                    </button>
                  </div>
                </>
              ) : siteAsk ? null : (
                <p className="hud-hint">
                  Describe a website and the preview appears here, or add a reference image and say “build
                  a website like this”. Try “Build a landing page for a coffee subscription”.
                </p>
              ))}
          </div>
        </section>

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
      </aside>

      {wide && site && (
        <div className="hud-wide" role="dialog" aria-modal="true" aria-label="Website preview">
          <button type="button" className="hud-button" onClick={() => setWide(false)} autoFocus>
            Close preview
          </button>
          <iframe title="Full-size preview of the generated website" sandbox="allow-scripts" srcDoc={site.html} />
        </div>
      )}
    </div>
  );
}