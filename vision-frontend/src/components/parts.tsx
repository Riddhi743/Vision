/* Small pieces the main screen is built from: the clock, the emblem, typed-out text, tables and bar charts. */
import { useEffect, useMemo, useState } from "react";
import type { Table } from "../lib/api";
import { THEMES } from "../hud/config";
import type { ThemeId } from "../hud/config";

export const clockTime = new Intl.DateTimeFormat(undefined, {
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
/* The date and time in the top bar. It ticks on its own, so the rest of the screen is
   not redrawn every second. */
export function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const tick = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(tick);
  }, []);
  return (
    <time dateTime={now.toISOString()}>
      <span>{longDate.format(now)}</span>
      <strong>
        {clockTime.format(now)} <small>{ZONE}</small>
      </strong>
    </time>
  );
}

/* How long ago something happened, kept up to date every five seconds. */
export function Ago({ at }: { at: Date }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const tick = window.setInterval(() => setNow(new Date()), 5000);
    return () => window.clearInterval(tick);
  }, []);
  return <time>{ago(at, now)}</time>;
}

/* The mark in the top bar: rings and spokes around a bright centre. */
export function Emblem({ size }: { size: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 48 48" fill="none" stroke="currentColor">
      <circle cx="24" cy="24" r="22" strokeWidth="1.500" opacity="0.9" />
      <circle cx="24" cy="24" r="15" strokeWidth="4" strokeDasharray="7.850 3.930" opacity="0.95" />
      <circle cx="24" cy="24" r="8" strokeWidth="1.500" />
      <circle cx="24" cy="24" r="4" fill="currentColor" stroke="none" />
    </svg>
  );
}
export const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

/* The console's look changed to the wave. The first time this version opens, start on the
   Wave theme with the colour flow off, whatever was saved before; after that, saved choices hold. */
export const NEW_LOOK = (() => {
  try {
    if (window.localStorage.getItem("vision-console-look") === "wave") return false;
    window.localStorage.setItem("vision-console-look", "wave");
  } catch {
    /* storage can be unavailable; the defaults below already give the new look */
  }
  return true;
})();

export function savedTheme(): ThemeId {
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
export function Typed({ text }: { text: string }) {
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

export function DataTable({ table, caption }: { table: Table; caption: string }) {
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
export function Bars({ table }: { table: Table }) {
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
