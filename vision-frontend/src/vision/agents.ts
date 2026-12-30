/* The seven specialist agents. Edit names, copy, colours, keywords and tile positions here. */

export interface Agent {
  id: string;
  name: string;
  /** Short technology line shown in small capitals. */
  tech: string;
  /** One or two sentences for the Agents section. */
  about: string;
  color: string;
  ink: string;
  /** Words that wake this agent while the visitor is speaking. */
  keywords: string[];
  /** Request that runs when the tile or "Try it" is clicked. */
  sample: string;
  /** Tile position in the hero, as percentages of its width and height. */
  pos: { left?: string; right?: string; top: string };
}

export const AGENTS: Agent[] = [
  {
    id: "analytics",
    name: "Analytics",
    tech: "Pandas · DuckDB · Plotly",
    about:
      "Upload a CSV, Excel or JSON file and ask questions. You get data-backed answers and interactive dashboards.",
    color: "#D62828",
    ink: "#FFFFFF",
    keywords: ["data", "csv", "excel", "chart", "dashboard", "sales", "region", "revenue", "analy"],
    sample: "Which region grew fastest last quarter?",
    pos: { left: "8%", top: "16%" },
  },
  {
    id: "market",
    name: "Market analysis",
    tech: "Market research",
    about: "Analyses a market and reports back with the data behind it.",
    color: "#C8D930",
    ink: "#0A0A0A",
    keywords: ["market", "competitor", "trend", "industry", "pricing"],
    sample: "Size up the market for AI video editors",
    pos: { left: "9%", top: "43%" },
  },
  {
    id: "research",
    name: "Research",
    tech: "Sources · summaries",
    about: "Looks into a question and comes back with what it found.",
    color: "#FFB703",
    ink: "#0A0A0A",
    keywords: [
      "research", "find out", "look up", "search", "sources", "summar", "is it true", "fact check",
      "verify", "latest", "news", "currently", "right now",
    ],
    sample: "Research what changed in the latest LangGraph release",
    pos: { left: "7%", top: "69%" },
  },
  {
    id: "website",
    name: "Website builder",
    tech: "Build · preview · revise",
    about:
      "Builds a website from your instructions, previews it locally and changes it as you keep talking.",
    color: "#9B7BFF",
    ink: "#0A0A0A",
    keywords: ["website", "landing", "web page", "webpage", "site", "homepage", "page like", "clone", "replica"],
    sample: "Build a landing page for a coffee subscription",
    pos: { right: "16%", top: "14%" },
  },
  {
    id: "browser",
    name: "Browser automation",
    tech: "Playwright",
    about: "Drives a real browser to get things done on the web.",
    color: "#2EC4C6",
    ink: "#0A0A0A",
    // Names of sites and apps are left out on purpose: the backend knows which apps are
    // installed and decides between opening an app, opening a site and working on a site.
    keywords: ["click", "automate", "log in", "fill", "add to cart", "book a", "buy "],
    sample: "Open Swiggy and find me the best biryani",
    pos: { right: "4.5%", top: "38%" },
  },
  {
    id: "computer",
    name: "Computer",
    tech: "Apps · files · settings",
    about: "Does things on this PC: opens apps and files, finds things, changes settings, runs commands.",
    color: "#7FB3FF",
    ink: "#0A0A0A",
    keywords: [
      "my computer", "my laptop", "my pc", "folder", "desktop", "downloads", "notepad", "calculator",
      "volume", "brightness", "screenshot", "wifi", "bluetooth", "shut down", "shutdown", "restart", "battery",
      "disk space", "file explorer",
    ],
    sample: "How much disk space is left on my laptop?",
    pos: { left: "30%", top: "84%" },
  },
  {
    id: "documents",
    name: "Documents",
    tech: "Reports · briefs",
    about: "Generates documents and reports on request.",
    color: "#2FBF71",
    ink: "#0A0A0A",
    keywords: ["document", "report", "write", "draft", "brief", "proposal"],
    sample: "Write a one-page report from this spreadsheet",
    pos: { right: "19%", top: "77%" },
  },
  {
    id: "video",
    name: "Video editing",
    tech: "FFmpeg · captions",
    about: "Edits an uploaded video: trims, captions, text, reels, joins clips and exports.",
    color: "#FF6B9D",
    ink: "#0A0A0A",
    keywords: [
      "video", "caption", "clip", "subtitle", "trim", "reel", "gif", "slow motion", "fade in", "fade out",
      "black and white", "footage",
    ],
    sample: "Add captions to my video",
    pos: { right: "5%", top: "66%" },
  },
];

/** Picks the agent whose keywords best match the text, or null. */
export function pickAgent(text: string): Agent | null {
  const t = text.toLowerCase();
  let best: Agent | null = null;
  let bestScore = 0;
  for (const agent of AGENTS) {
    const score = agent.keywords.filter((k) => t.includes(k)).length;
    if (score > bestScore) {
      best = agent;
      bestScore = score;
    }
  }
  return best;
}