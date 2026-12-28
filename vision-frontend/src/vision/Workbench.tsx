import { useRef } from "react";
import "./workbench.css";

/* Shapes returned by api.py */
export type Cell = string | number | boolean | null;
export interface Table {
  columns: string[];
  rows: Cell[][];
  total: number;
}
export interface Dataset {
  dataset_id: string;
  source: string;
  rows: number;
  columns: string[];
  issues: string[];
  preview: Table;
}
export interface Answer {
  question: string;
  explanation: string;
  sql: string;
  assumptions: string;
  source: string;
  seconds: number;
  table: Table | null;
}
export interface Site {
  site_id: string;
  html: string;
}
export type Mode = "data" | "site";

interface WorkbenchProps {
  mode: Mode;
  onMode: (mode: Mode) => void;
  dataset: Dataset | null;
  answer: Answer | null;
  site: Site | null;
  uploading: boolean;
  error: string;
  onUpload: (file: File) => void;
  onNewSite: () => void;
}

function DataTable({ table, caption }: { table: Table; caption: string }) {
  return (
    <figure className="wb-figure">
      <div className="wb-scroll" tabIndex={0} role="region" aria-label={caption}>
        <table className="wb-table">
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
                    {cell === null ? "" : String(cell)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <figcaption className="vz-mono wb-dim">
        {caption}
        {table.total > table.rows.length
          ? ` · showing ${table.rows.length} of ${table.total} rows`
          : ""}
      </figcaption>
    </figure>
  );
}

export default function Workbench({
  mode,
  onMode,
  dataset,
  answer,
  site,
  uploading,
  error,
  onUpload,
  onNewSite,
}: WorkbenchProps) {
  const input = useRef<HTMLInputElement>(null);

  return (
    <section className="vp-section" id="workbench" aria-labelledby="workbench-title">
      <div className="vp-inner">
        <header className="vp-head">
          <span className="vp-pill">Workbench</span>
          <h2 className="vp-h2" id="workbench-title">
            Your work shows up here.
          </h2>
          <div className="wb-tabs" role="group" aria-label="Workspace">
            <button
              type="button"
              className={mode === "data" ? "is-active" : undefined}
              aria-pressed={mode === "data"}
              onClick={() => onMode("data")}
            >
              Data analysis
            </button>
            <button
              type="button"
              className={mode === "site" ? "is-active" : undefined}
              aria-pressed={mode === "site"}
              onClick={() => onMode("site")}
            >
              Website builder
            </button>
          </div>
        </header>

        {error && (
          <p className="wb-error" role="alert">
            {error}
          </p>
        )}

        {mode === "data" && (
          <div className="wb-stack">
            <div className="wb-row">
              <input
                ref={input}
                type="file"
                accept=".csv,.xlsx,.json"
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) onUpload(file);
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                className="wb-upload"
                disabled={uploading}
                onClick={() => input.current?.click()}
              >
                {uploading ? "Uploading" : dataset ? "Upload another file" : "Upload a dataset"}
              </button>
              <span className="vz-mono wb-dim">
                {dataset
                  ? `${dataset.source} · ${dataset.rows} rows · ${dataset.columns.length} columns`
                  : "CSV, Excel or JSON, up to 20 MB"}
              </span>
            </div>

            {!dataset && (
              <p className="wb-empty">
                Upload a file, then go back to the top and ask about it by voice or by typing.
              </p>
            )}

            {dataset && dataset.issues.length > 0 && (
              <ul className="wb-issues">
                {dataset.issues.map((issue) => (
                  <li key={issue}>{issue}</li>
                ))}
              </ul>
            )}

            {dataset && !answer && <DataTable table={dataset.preview} caption="First rows" />}

            {answer && (
              <article className="wb-answer">
                <p className="vz-mono wb-dim">“{answer.question}”</p>
                <p className="wb-explain">{answer.explanation}</p>
                {answer.table === null ? (
                  <p className="wb-empty">No calculation was run.</p>
                ) : answer.table.rows.length === 0 ? (
                  <p className="wb-empty">The query matched no rows.</p>
                ) : (
                  <DataTable table={answer.table} caption="Result" />
                )}
                <details className="wb-evidence" open>
                  <summary>Evidence</summary>
                  {answer.sql && <pre className="wb-sql">{answer.sql}</pre>}
                  <dl className="wb-facts">
                    <div>
                      <dt className="vz-mono">Source</dt>
                      <dd>{answer.source}</dd>
                    </div>
                    <div>
                      <dt className="vz-mono">Assumptions</dt>
                      <dd>{answer.assumptions || "None stated"}</dd>
                    </div>
                    <div>
                      <dt className="vz-mono">Time taken</dt>
                      <dd>{answer.seconds.toFixed(2)} s</dd>
                    </div>
                  </dl>
                </details>
              </article>
            )}
          </div>
        )}

        {mode === "site" && (
          <div className="wb-stack">
            {site ? (
              <>
                {/* sandbox without allow-same-origin: generated scripts cannot touch this page */}
                <iframe
                  className="wb-frame"
                  title="Preview of the generated website"
                  sandbox="allow-scripts"
                  srcDoc={site.html}
                />
                <div className="wb-row">
                  <span className="vz-mono wb-dim">
                    Ask for a change at the top and the preview updates
                  </span>
                  <button type="button" className="wb-upload" onClick={onNewSite}>
                    Start a new site
                  </button>
                </div>
              </>
            ) : (
              <p className="wb-empty">
                Go back to the top and describe a website, for example “Build a landing page for a
                coffee subscription”.
              </p>
            )}
          </div>
        )}
      </div>
    </section>
  );
}