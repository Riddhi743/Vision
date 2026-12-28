import { useEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import VisionHero from "./VisionHero";
import type { VisionHeroHandle, VisionHeroProps } from "./VisionHero";
import { AGENTS } from "./agents";

/* ---------- Page content. Edit the copy here. ---------- */

const LINKS = [
  { id: "agents", label: "Agents" },
  { id: "how", label: "How it works" },
  { id: "stack", label: "Stack" },
  { id: "roadmap", label: "Roadmap" },
];

const STEPS = [
  {
    title: "Ask",
    text: "Speak or type in plain language. VISION keeps the conversation in memory, so follow-ups just work.",
  },
  {
    title: "Plan",
    text: "A central LangGraph orchestrator breaks the request into steps and picks the agents and tools for each one.",
  },
  {
    title: "Act",
    text: "Agents run their tools inside a sandbox. Permission controls and human approvals keep you in charge.",
  },
  {
    title: "Verify",
    text: "VISION checks what it produced and recovers from errors before it reports back.",
  },
];

const STACK = [
  { label: "Orchestration", items: ["LangGraph"], color: "#C8D930", ink: "#0A0A0A" },
  { label: "Model", items: ["Claude"], color: "#2EC4C6", ink: "#0A0A0A" },
  { label: "Backend", items: ["FastAPI", "Python"], color: "#D62828", ink: "#FFFFFF" },
  { label: "Frontend", items: ["React", "TypeScript"], color: "#9B7BFF", ink: "#0A0A0A" },
  { label: "Data", items: ["Pandas", "DuckDB", "Plotly"], color: "#FFB703", ink: "#0A0A0A" },
  { label: "Browser", items: ["Playwright"], color: "#2FBF71", ink: "#0A0A0A" },
  { label: "Video", items: ["FFmpeg"], color: "#FF6B9D", ink: "#0A0A0A" },
];

const ROADMAP = [
  {
    tag: "First three days",
    title: "Analytics and website generation",
    text: "A working analytics system and a workflow that builds websites from instructions.",
    color: "#D62828",
  },
  {
    tag: "Next",
    title: "Market analysis",
    text: "The market-analysis agent joins the orchestrator.",
    color: "#C8D930",
  },
  {
    tag: "Then",
    title: "Reliability and docs",
    text: "Reliability testing and documentation.",
    color: "#2EC4C6",
  },
  {
    tag: "Milestone",
    title: "Video editing",
    text: "Captions, transitions and exports.",
    color: "#FF6B9D",
  },
  {
    tag: "Long term",
    title: "JARVIS and ULTRON",
    text: "A modular platform that connects with both, one step at a time.",
    color: "#9B7BFF",
  },
];

/* ---------- Helpers ---------- */

function scrollToTop() {
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  window.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" });
}

interface SectionProps {
  id: string;
  label: string;
  ghost: string;
  title: string;
  lead: string;
  children: ReactNode;
}

function Section({ id, label, ghost, title, lead, children }: SectionProps) {
  return (
    <section className="vp-section" id={id} aria-labelledby={`${id}-title`}>
      <div className="vp-ghost" aria-hidden="true">
        {ghost}
      </div>
      <div className="vp-inner">
        <header className="vp-head">
          <span className="vp-pill">{label}</span>
          <h2 className="vp-h2" id={`${id}-title`}>
            {title}
          </h2>
          <p className="vp-lead">{lead}</p>
        </header>
        {children}
      </div>
    </section>
  );
}

/* ---------- Page ---------- */

export default function VisionPage({ afterHero, ...props }: VisionHeroProps & { afterHero?: ReactNode }) {
  const hero = useRef<VisionHeroHandle>(null);
  const [active, setActive] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);

  /* Highlight the header link for the section on screen. */
  useEffect(() => {
    const ids = ["top", ...LINKS.map((l) => l.id)];
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) setActive(entry.target.id === "top" ? "" : entry.target.id);
        }
      },
      { rootMargin: "-45% 0px -50% 0px" },
    );
    ids.forEach((id) => {
      const el = document.getElementById(id);
      if (el) observer.observe(el);
    });
    return () => observer.disconnect();
  }, []);

  const tryIt = (sample: string) => {
    scrollToTop();
    hero.current?.run(sample);
  };

  return (
    <div className="vp">
      <header className={`vp-header ${menuOpen ? "is-open" : ""}`}>
        <a className="vp-logo" href="#top" onClick={() => setMenuOpen(false)}>
          <svg aria-hidden="true" width="26" height="26" viewBox="0 0 24 24" fill="none">
            <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="2" />
            <circle cx="12" cy="12" r="4" fill="#C8D930" />
          </svg>
          VISION
        </a>
        <button
          type="button"
          className="vp-menu"
          aria-expanded={menuOpen}
          aria-controls="vp-links"
          onClick={() => setMenuOpen((open) => !open)}
        >
          {menuOpen ? "Close" : "Menu"}
        </button>
        <nav className="vp-links" id="vp-links" aria-label="Sections">
          {LINKS.map((link) => (
            <a
              key={link.id}
              href={`#${link.id}`}
              className={active === link.id ? "is-active" : undefined}
              aria-current={active === link.id ? "true" : undefined}
              onClick={() => setMenuOpen(false)}
            >
              {link.label}
            </a>
          ))}
          <a className="vp-try" href="#top" onClick={() => setMenuOpen(false)}>
            Talk to VISION
          </a>
        </nav>
      </header>

      <main>
        <VisionHero ref={hero} {...props} />
            {afterHero}
        <Section
          id="agents"
          label="Agents"
          ghost="AGENTS"
          title="Seven specialists, one conversation."
          lead="Each agent is good at one kind of work. You never pick one yourself: say what you need and the orchestrator sends it to the right place."
        >
          <div className="vp-agents">
            {AGENTS.map((agent, i) => (
              <article
                key={agent.id}
                className="vp-card"
                style={{ "--c": agent.color, "--tile-ink": agent.ink } as CSSProperties}
              >
                <span className="vp-chip vz-mono" aria-hidden="true">
                  {String(i + 1).padStart(2, "0")}
                </span>
                <h3 className="vp-h3">{agent.name}</h3>
                <p className="vp-text">{agent.about}</p>
                <p className="vz-mono vp-tech">{agent.tech}</p>
                <button
                  type="button"
                  className="vp-tryit"
                  aria-label={`Try the ${agent.name} agent`}
                  onClick={() => tryIt(agent.sample)}
                >
                  Try it <span aria-hidden="true">→</span>
                </button>
              </article>
            ))}
            <article className="vp-card is-lime">
              <span className="vz-mono">Orchestrator</span>
              <h3 className="vp-h3">One brain coordinates all seven.</h3>
              <p className="vp-text">
                A central LangGraph orchestrator plans the task, calls the agents and checks the
                result.
              </p>
            </article>
          </div>
        </Section>

        <Section
          id="how"
          label="How it works"
          ghost="HOW"
          title="It plans, it acts, it checks its work."
          lead="Every request goes through the same four steps, whether it is a question about a spreadsheet or a whole website."
        >
          <ol className="vp-steps">
            {STEPS.map((step, i) => (
              <li key={step.title} className="vp-step">
                <span className="vp-num" aria-hidden="true">
                  {String(i + 1).padStart(2, "0")}
                </span>
                <h3 className="vp-h3">{step.title}</h3>
                <p className="vp-text">{step.text}</p>
              </li>
            ))}
          </ol>
        </Section>

        <Section
          id="stack"
          label="Stack"
          ghost="STACK"
          title="Built on tools you can inspect."
          lead="The model runs locally through Ollama, so your files and conversations stay on your own machine."
        >
          <dl className="vp-stack">
            {STACK.map((row) => (
              <div key={row.label} className="vp-row">
                <dt className="vz-mono">{row.label}</dt>
                <dd>
                  {row.items.map((item) => (
                    <span
                      key={item}
                      className="vp-tag"
                      style={{ background: row.color, color: row.ink }}
                    >
                      {item}
                    </span>
                  ))}
                </dd>
              </div>
            ))}
          </dl>
        </Section>

        <Section
          id="roadmap"
          label="Roadmap"
          ghost="NEXT"
          title="Where VISION goes from here."
          lead="Analytics and website generation come first. Everything else plugs into the same orchestrator after that."
        >
          <ol className="vp-road">
            {ROADMAP.map((item) => (
              <li
                key={item.title}
                className="vp-stop"
                style={{ "--c": item.color } as CSSProperties}
              >
                <span className="vz-mono vp-when">{item.tag}</span>
                <h3 className="vp-h3">{item.title}</h3>
                <p className="vp-text">{item.text}</p>
              </li>
            ))}
          </ol>
        </Section>

        <section className="vp-section vp-final" aria-labelledby="final-title">
          <div className="vp-inner">
            <h2 className="vp-h2" id="final-title">
              Say it once.
            </h2>
            <a className="vp-big" href="#top">
              Talk to VISION
            </a>
          </div>
        </section>
      </main>

      <footer className="vp-footer">
        <span>VISION · Built for Influnexus</span>
        <a href="#top">Back to top ↑</a>
      </footer>
    </div>
  );
}