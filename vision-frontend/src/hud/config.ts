/* The words, lists and settings of the main screen. Change the app's wording here. */
import type { QuickId } from "../components/Icons";

/* ---------- Settings you are likely to change ---------- */

/** Agents with a working backend. The rest answer "not connected yet". */
export const CONNECTED = new Set(["analytics", "website", "browser", "research", "computer", "video"]);

/** Agents that act step by step and may stop to ask: one tab, one endpoint and one wording each. */
export type Worker = "browser" | "computer";
export const WORKERS: Record<Worker, { url: string; yes: string; no: string; yesSay: string; noSay: string; empty: string }> = {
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
export const THEMES = [{ id: "wave", name: "Wave" }] as const;
export type ThemeId = (typeof THEMES)[number]["id"];

/** With Flow on, the console moves to the next theme this often (milliseconds). */
export const FLOW_EVERY = 30000;

/** "call Rahul", "please dial 98765 43210": what follows the verb is who to call. */
export const CALL_REQUEST = /^\s*(?:please\s+|can you\s+|could you\s+)?(?:call|dial|ring|phone)\s+(.+)$/i;
export const SAID_YES = /\b(yes|yeah|yep|ok|okay|sure|call|send|go ahead|do it|haan|ha)\b/i;
/* "WhatsApp Rahul that...", "call mom on WhatsApp". Speech and quick typing spell it many ways
   ("whats app", "watsapp", "whatsap"). The spellings that are also a greeting ("whassup",
   "what's up") only count next to something to do: "whassup call mom", not "whassup?". */
const WA_NAME = /\bwh?at+'?s\s?ap+\b|\bwh?atsup+\b|\bvatsap+\b|\bwtsap+\b/i;
const WA_LOOSE = /\bwhat'?s\s?up+\b|\bwh?as+up+\b|\bwh?at?s+up+\b|\bwh?az+up+\b/i;
const WA_DO = /\b(call|video\s?call|ring|dial|message|msg|text|send|tell|ping)\b/i;
/* "video call Mom" with no app named is a call too, never a job for the video editor. */
const VIDEO_CALL = /\b(?:video|vdo)\s?call\b/i;
export const WHATSAPP = {
  test: (said: string) => WA_NAME.test(said) || (WA_LOOSE.test(said) && WA_DO.test(said)) || VIDEO_CALL.test(said),
};
/* A process a request can be continued with. While its pop-up is open, what the user says
   or types there goes to it; with the pop-up closed, every request is a new one and goes
   to whichever agent suits it. */
export type Proc = "site" | "video" | "browser" | "computer" | "data" | "phone" | "whatsapp";
export const PROCS: Record<Proc, { name: string; colour: string; next: string }> = {
  site: { name: "Website builder", colour: "#9b7bff", next: "Say or type what to change on the page." },
  video: { name: "Video editor", colour: "#ff6b9d", next: "Say or type the next edit." },
  browser: { name: "Browser agent", colour: "#2ec4c6", next: "Say or type what it should do next in the browser." },
  computer: { name: "Computer agent", colour: "#7fb3ff", next: "Say or type what it should do next on this PC." },
  data: { name: "Analytics", colour: "#ff8a5c", next: "Ask another question about the file." },
  phone: { name: "Phone", colour: "#7fb3ff", next: "" },
  whatsapp: { name: "WhatsApp", colour: "#35d07f", next: "" },
};
export type WhatsAppAsk = {
  action: "message" | "call" | "video";
  name: string;
  number: string;
  text: string;
  /** The person is not known yet: what is said next is their name. */
  needName?: boolean;
};
/** A yes and nothing else: "yes", "ok call", "haan send it". "call Mummy Ji" is a name, not a yes. */
export const ONLY_YES = /^\W*(?:(?:yes|yeah|yep|ya|ok|okay|sure|call|send|go ahead|do it|haan|ha|please|it|now|them|him|her)\W*)+$/i;
/* A call said so plainly that no model is needed to read it: "whatsapp call Mom", "video call
   Mom on whatsapp", "call Rahul". Anything less plain returns null and is read by the model. */
const WA_WORD = "(?:wh?at+'?s\\s?ap+|wh?atsup+|vatsap+|what'?s\\s?up+|wh?as+up+|wh?at?s+up+|wh?az+up+)";
const WA_FIRST = new RegExp(`^(?:please\\s+)?${WA_WORD}\\s+(video\\s+)?call\\s+(?:to\\s+)?(.+)$`, "i");
const WA_LAST = new RegExp(`^(?:please\\s+)?(video\\s+)?call\\s+(?:to\\s+)?(.+?)\\s+(?:on|in|via|through|using|from)\\s+${WA_WORD}$`, "i");
const PLAIN_CALL = /^(?:please\s+)?(?:call|dial|ring|phone)\s+(?:to\s+)?(.+)$/i;
const NOT_A_NAME = /^(?:me|it|us|a|an|the|this|that|off|back|up|out|in|for|on|video|voice)\b|\b(?:and|then|after|when|if|about|because)\b/i;
export function quickCall(said: string): { whatsapp: boolean; video: boolean; who: string } | null {
  const s = said.trim().replace(/[.!?]+$/, "").replace(/\s+/g, " ");
  const wa = WA_FIRST.exec(s) ?? WA_LAST.exec(s);
  const who = (wa ? wa[2] : PLAIN_CALL.exec(s)?.[1])?.trim();
  if (!who || who.split(" ").length > 4 || NOT_A_NAME.test(who) || new RegExp(WA_WORD, "i").test(who)) return null;
  return { whatsapp: !!wa, video: !!wa?.[1], who };
}
export const WA_WHO = "Who on WhatsApp? Say the name as it is saved there.";
/** "call Rahul Sharma", "it is Rahul Sharma." said as an answer: the name in it. */
export const waName = (said: string) =>
  said
    .trim()
    .replace(/^(?:please\s+)?(?:(?:video\s+)?call|message|text|whatsapp|it'?s|it is|the name is|name is)\s+/i, "")
    .replace(/\s+on\s+whatsapp\s*$/i, "")
    .replace(/[.?!,]+$/, "")
    .replace(/\s+/g, " ");
export const waQuestion = (a: WhatsAppAsk) => {
  const who = a.name || a.number;
  return a.action === "message"
    ? `Send this to ${who} on WhatsApp: "${a.text}"?`
    : `Start a WhatsApp ${a.action === "video" ? "video call" : "call"} to ${who}?`;
};
export const SAID_NO = /\b(no|nope|don'?t|do not|cancel|stop|wait|nahi|mat)\b/i;

/** Languages you can speak in. The code is what the browser's speech recognition expects. */
export const SPEECH_LANGS = [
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
export const STAGES = ["Route", "Run", "Reply"];

export type Tab = "answer" | "evidence" | "site" | "video" | "browser" | "research" | "computer";
export const TABS: Tab[] = ["answer", "evidence", "site", "video", "browser", "research", "computer"];
export const TAB_NAMES: Record<Tab, string> = {
  answer: "Answer",
  evidence: "Evidence",
  site: "Website",
  video: "Video",
  browser: "Browser",
  research: "Research",
  computer: "Computer",
};
/* What each Explore tab is for, shown while it is still empty. Icons are one path on a 24 by 24 grid. */
export const TAB_INFO: Record<Tab, { icon: string; title: string; about: string; tries: string[] }> = {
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
export const KIND_NAMES: Record<LogKind, string> = {
  heard: "You said",
  typed: "You typed",
  file: "File",
  route: "Sent to",
  result: "Result",
  reply: "Vision",
  fault: "Problem",
};
/* Requests offered under the box on the home screen. */
export const TRIES = ["What can you do?", "Latest AI news", "Build a coffee shop website", "Add captions to my video"];

/* The sections in the left menu. Each icon is one SVG path on a 24 by 24 grid. */
export type View = "overview" | "results" | "data" | "memory" | "agents" | "settings" | "about";
export const VIEWS: { id: View; name: string; about: string; icon: string }[] = [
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
export const VERSION = "1.0.0";
/* The four rings of the system monitor. */
export const GAUGES = [
  { id: "cpu", name: "CPU", colour: "#2aa9ff" },
  { id: "ram", name: "RAM", colour: "#8b5cf6" },
  { id: "gpu", name: "GPU", colour: "#22e58b" },
  { id: "disk", name: "Disk", colour: "#ff9a2e" },
] as const;
export interface SystemLoad {
  cpu: number;
  ram: number;
  gpu: number | null;
  disk: number;
}
/* Shortcuts on the home screen: each opens a section or starts a request in the box. */
export const QUICK: { id: QuickId; name: string; view?: View; draft?: string }[] = [
  { id: "search", name: "Search Web", draft: "Search the web for " },
  { id: "data", name: "Analyze Data", view: "data" },
  { id: "tool", name: "Run Tool", view: "agents" },
  { id: "files", name: "Open Files", draft: "Open the folder " },
];
/* The two newest things VISION learned, shown on the home screen. */
export const FEATURES: { tab: "video" | "site"; name: string; about: string }[] = [
  { tab: "video", name: "Video Editor", about: "Trim · Captions · Reels" },
  { tab: "site", name: "Website Builder", about: "Build · Clone · Edit" },
];
export const SOURCE_USE = { cited: "Cited", read: "Read", found: "Found" } as const;
export type LogKind = "heard" | "typed" | "file" | "route" | "result" | "reply" | "fault";
export interface LogEntry {
  id: number;
  at: Date;
  kind: LogKind;
  text: string;
}
export interface Link {
  online: boolean | null;
  ms: number | null;
  model?: string;
}
