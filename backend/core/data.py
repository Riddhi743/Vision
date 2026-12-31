import hashlib, io, json, re, warnings
import pandas as pd

# ---------------------------------------------------------------------------
# Reading files
# ---------------------------------------------------------------------------

def _read_csv(raw):
    """Read any delimited text file as plain text. Types are worked out in clean()."""
    # The delimiter is whichever of , ; tab | appears most in the header line.
    head = raw[:65536].decode("utf-8", errors="ignore").lstrip("\ufeff")
    first = next((line for line in head.splitlines() if line.strip()), "")
    sep = max(",;\t|", key=first.count)
    for enc in ("utf-8-sig", "cp1252"):
        try:
            return pd.read_csv(io.BytesIO(raw), dtype=str, sep=sep, encoding=enc)
        except UnicodeDecodeError:
            continue
    return pd.read_csv(io.BytesIO(raw), dtype=str, sep=sep, encoding="latin-1")


def load(file):
    raw = file.getvalue()
    name = file.name.lower()
    if name.endswith(".csv"):
        df = _read_csv(raw)
    elif name.endswith(".xlsx"):
        df = pd.read_excel(io.BytesIO(raw))
    else:
        obj = json.loads(raw)
        if isinstance(obj, dict):            # {"data": [ ...records... ]}
            lists = [v for v in obj.values() if isinstance(v, list)]
            if len(lists) == 1:
                obj = lists[0]
        df = pd.json_normalize(obj)

    cols = []
    for c in df.columns:
        base = re.sub(r"\W+", "_", str(c).strip().lower()).strip("_") or "col"
        if base[0].isdigit():
            base = "c_" + base
        new, i = base, 2
        while new in cols:
            new, i = f"{base}_{i}", i + 1
        cols.append(new)
    df.columns = cols

    df = clean(df)
    df.insert(0, "source_row", range(1, len(df) + 1))
    df.attrs["name"] = file.name
    source = f"{file.name} (sha256 {hashlib.sha256(raw).hexdigest()[:12]})"
    return df, source


# ---------------------------------------------------------------------------
# Working out what each column holds
# ---------------------------------------------------------------------------

NULLS = {"", "na", "n/a", "nan", "null", "none", "nil", "-", "--", "?"}
OK_SHARE = 0.95                      # share of values that must fit before a column is converted
PLAIN = r"-?(\d+\.?\d*|\.\d+)"       # 12   -3.5   .5

DATE = re.compile(
    r"^(\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}"               # 3/1/2012   2012-01-03   31.12.2024
    r"|\d{1,2}[-/ ]?[A-Za-z]{3,9}[-/ ,]*\d{2,4}"       # 3 Jan 2024   03-Jan-24
    r"|[A-Za-z]{3,9}\.? \d{1,2},? \d{2,4})"            # Jan 3, 2024
    r"([ T]\d{1,2}:\d{2}.*)?$")


def _strip(v):
    """Remove what surrounds a number: currency, percent signs, spaces, brackets."""
    s = v.str.replace(r"^\((.+)\)$", r"-\1", regex=True)             # (1,200) is -1,200
    s = s.str.replace(r"[₹$€£¥%\s]", "", regex=True)
    s = s.str.replace(r"(?i)^(-?)(rs\.?|inr|usd|eur|gbp)", r"\1", regex=True)
    return s.str.replace(r"(?i)(inr|usd|eur|gbp)$", "", regex=True)


def _comma_decimal(s):
    """True when a column clearly writes decimals with a comma: 1.234,56 or 12,5."""
    commas = s.str.contains(",", regex=False)
    if not commas.any():
        return False
    if s.str.contains(r"\.\d{3},\d").any():
        return True
    return bool(not s.str.contains(".", regex=False).any()
                and not s[commas].str.fullmatch(r"-?\d{1,3}(,\d{2,3})+").all()
                and s[commas].str.fullmatch(r"-?\d+,\d+").all())


def _as_numbers(v, european):
    """Text values -> (numbers, comma_was_decimal), or None when the column is not numeric.

    `european` is True when another column in the same file uses a decimal comma,
    which settles what 1.000 means in this one.
    """
    if v.str.match(r"-?0\d").any():          # leading zeros: codes, PINs, phone numbers
        return None
    s = _strip(v)
    commas = s.str.contains(",", regex=False)
    dots = s.str.contains(".", regex=False)
    dot_groups = bool(dots.any() and not commas.any()
                      and s[dots].str.fullmatch(r"-?\d{1,3}(\.\d{3})+").all())
    many_groups = dot_groups and bool(s[dots].str.fullmatch(r"-?\d{1,3}(\.\d{3}){2,}").all())
    decimal_comma = _comma_decimal(s) or many_groups or (dot_groups and european)
    if decimal_comma:
        grouped = s.str.fullmatch(r"-?\d{1,3}(\.\d{3})*(,\d+)?") | s.str.fullmatch(r"-?\d+(,\d+)?")
        s = s.where(grouped).str.replace(".", "", regex=False).str.replace(",", ".", regex=False)
    else:
        # 1,234.5 and Indian 1,00,000 are fine; 1,2,3 is a list, not a number
        grouped = ~commas | s.str.fullmatch(r"-?\d{1,3}(,\d{2,3})+(\.\d+)?")
        s = s.where(grouped).str.replace(",", "", regex=False)

    nums = pd.to_numeric(s.where(s.str.fullmatch(PLAIN)), errors="coerce")
    if nums.notna().sum() < OK_SHARE * len(v):
        return None
    return nums, decimal_comma


def _as_dates(v):
    """Text values -> (ISO date text, note), or None when the column is not dates."""
    if v.str.match(DATE).mean() < OK_SHARE:
        return None
    parts = v.str.extract(r"^(\d{1,2})[-/.](\d{1,2})[-/.]\d{2,4}")
    first, second = pd.to_numeric(parts[0]), pd.to_numeric(parts[1])
    numeric_style = bool(first.notna().any())            # 3/1/2012 style, order unclear
    dayfirst = bool((first > 12).any())
    unclear = numeric_style and not dayfirst and not bool((second > 12).any())
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            d = pd.to_datetime(v, errors="coerce", dayfirst=dayfirst)
            if d.notna().mean() < OK_SHARE:
                d = pd.to_datetime(v, errors="coerce", dayfirst=dayfirst, format="mixed")
    except Exception:
        return None
    if d.notna().mean() < OK_SHARE:
        return None
    return _iso(d), (
        "" if not numeric_style
        else "day/month order is unclear, read as month first" if unclear
        else "read as day first" if dayfirst else "read as month first")


def _iso(d):
    """Dates as text SQLite can sort and compare: 2016-12-30."""
    known = d.dropna()
    whole_days = bool((known.dt.normalize() == known).all())
    return d.dt.strftime("%Y-%m-%d" if whole_days else "%Y-%m-%d %H:%M:%S")


def clean(df):
    """Give every column the right type, whatever the file looks like.

    Nothing here is tuned to one file: each text column is tested for numbers
    (separators, currency, percent, brackets for negatives) and then for dates,
    and is converted only when at least 95% of its values fit. Everything that
    was changed is recorded in df.attrs["notes"] so the user can see it.
    """
    notes, date_cols, texts = [], [], {}
    for c in df.columns:
        col = df[c]
        if col.dtype.kind == "M":                        # real dates, e.g. from Excel
            df[c] = _iso(col)
            date_cols.append(c)
            continue
        if col.dtype.kind != "O":
            continue
        if col.map(lambda x: isinstance(x, (list, dict))).any():
            df[c] = col.astype(str)
            continue
        if not col.dropna().map(lambda x: isinstance(x, str)).all():
            continue                                     # mixed types: validate() reports it
        text = col.str.strip()
        text = text.mask(text.str.lower().isin(NULLS))
        df[c] = text
        if text.notna().any():
            texts[c] = text.dropna()

    european = any(_comma_decimal(_strip(v)) for v in texts.values())

    for c, v in texts.items():
        found = _as_numbers(v, european)
        if found is not None:
            nums, comma_decimal = found
            bad = nums[nums.isna()]
            full = nums.reindex(df.index)
            if full.notna().all() and (full % 1 == 0).all():
                full = full.astype("int64")
            df[c] = full
            if comma_decimal:
                notes.append(f"{c}: read as numbers (comma taken as the decimal point)")
            elif not v[nums.notna()].str.fullmatch(PLAIN).all():
                notes.append(f"{c}: read as numbers (separators and symbols removed)")
            if len(bad):
                rows = [int(i) + 1 for i in bad.index[:5]]
                what = "1 value is not a number and was" if len(bad) == 1 \
                    else f"{len(bad)} values are not numbers and were"
                notes.append(f"{c}: {what} left empty (e.g. data rows {rows})")
            continue

        found = _as_dates(v)
        if found is not None:
            dates, how = found
            df[c] = dates.reindex(df.index)
            date_cols.append(c)
            if how:
                notes.append(f"{c}: {how}")

    df.attrs["notes"] = notes
    df.attrs["date_cols"] = date_cols
    return df


# ---------------------------------------------------------------------------
# Checks shown to the user
# ---------------------------------------------------------------------------

def validate(df):
    body = df.drop(columns="source_row")
    issues = list(df.attrs.get("notes", []))
    for c in body.columns:
        missing = int(body[c].isna().sum())
        if missing:
            rows = df.loc[df[c].isna(), "source_row"].head(5).tolist()
            issues.append(f"{c}: {missing} missing (e.g. data rows {rows})")
        if body[c].dropna().map(type).nunique() > 1:
            issues.append(f"{c}: mixed data types")
        if body[c].dtype.kind == "O":
            nums = pd.to_numeric(body[c], errors="coerce").notna().sum()
            if 0 < nums < body[c].notna().sum():
                issues.append(f"{c}: some values are numbers, others are text")
    dupes = int(body.duplicated().sum())
    if dupes:
        issues.append(f"{dupes} duplicate rows")
    return issues