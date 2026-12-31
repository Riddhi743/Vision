import json, sqlite3, time
import pandas as pd
from core.llm import ask_llm

MAX_HISTORY = 6                # earlier questions kept, so a short answer to "which one?" makes sense

ALLOWED = {sqlite3.SQLITE_SELECT, sqlite3.SQLITE_READ, sqlite3.SQLITE_FUNCTION}

SYSTEM = """You answer questions about one uploaded dataset, stored as SQLite table `data`.
Return JSON: {"sql": "...", "explanation": "...", "assumptions": "...", "question": "..."}.

1. If the question needs a calculation or a lookup, write ONE SQLite SELECT query
   in "sql". Use only the listed columns. Compare text case-insensitively.
2. If the question is about the dataset itself (what it is, what it contains,
   its columns, what could be analysed), set "sql" to "" and answer in
   "explanation" using the file name, row count and column list. Say what the
   data appears to be about and name the main columns.
3. If neither is possible, set "sql" to "" and say why in "explanation".
4. Ask instead of assuming. If the question fits more than one column, measure or
   period and the choice would change the answer (for example "sales" when there are
   both amount and quantity columns, or "last month" when the dates do not make it
   clear), set "sql" to "" and put one short question in "question", naming the choices.
   Do not ask when only one column fits or the earlier questions settle it. Otherwise
   leave "question" as "". Small choices you did make go in "assumptions"."""

def schema(df, share_values):
    dates = df.attrs.get("date_cols", [])
    lines = []
    for c in df.columns:
        col = df[c]
        line = f"{c} ({'date, stored as YYYY-MM-DD text' if c in dates else col.dtype})"
        if c != "source_row" and col.notna().any() and (c in dates or col.dtype.kind in "if"):
            line += f" from {col.min()} to {col.max()}"
        elif share_values and col.dtype.kind == "O" and col.nunique() <= 15:
            line += f" values: {col.dropna().unique().tolist()}"
        lines.append(line)
    return "\n".join(lines)
def run_sql(df, sql):
    con = sqlite3.connect(":memory:")
    df.to_sql("data", con, index=False)
    con.set_authorizer(lambda action, *_: sqlite3.SQLITE_OK
                       if action in ALLOWED else sqlite3.SQLITE_DENY)
    deadline = time.monotonic() + 5
    con.set_progress_handler(lambda: time.monotonic() > deadline, 10_000)
    try:
        chunks = pd.read_sql_query(sql, con, chunksize=1000)
        return next(chunks, pd.DataFrame())
    finally:
        con.close()

def answer(df, question, history, share_values):
    earlier = ""
    for h in history[-MAX_HISTORY:]:
        earlier += f"- User: {h['question']}\n"
        if h.get("asked"):
            earlier += f"  You asked: {h['asked']}\n"
        elif h.get("sql"):
            earlier += f"  You ran: {h['sql']}\n"
    prompt = (f"File: {df.attrs.get('name', 'unknown')}\nRows: {len(df)}\n"
              f"Columns:\n{schema(df, share_values)}\n\n"
              + (f"Earlier questions:\n{earlier}\n" if earlier else "")
              + f"Question: {question}")
    plan = json.loads(ask_llm(SYSTEM, prompt, json_mode=True))
    try:
        plan["result"] = run_sql(df, plan["sql"]) if plan.get("sql") else None
    except Exception as e:
        retry = f"{prompt}\n\nYour SQL failed:\n{plan['sql']}\nError: {e}\nReturn a corrected query."
        plan = json.loads(ask_llm(SYSTEM, retry, json_mode=True))
        plan["result"] = run_sql(df, plan["sql"]) if plan.get("sql") else None
    return plan