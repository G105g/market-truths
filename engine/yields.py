"""Treasury yields: candles from Cboe's yield indexes (through Yahoo Finance's chart service), the 2-year from the
US Treasury and FRED, and note and bond auctions from TreasuryDirect. Keyless; rule-based; no AI."""
from __future__ import annotations

import datetime as dt
import urllib.parse
from concurrent.futures import ThreadPoolExecutor

from .util import Cache, FetchError, Health, fetch_json, fetch_text, iso, to_et, utcnow

EPOCH = dt.datetime(1970, 1, 1, tzinfo=dt.timezone.utc)

# key, name, Yahoo symbol, Treasury curve column used for the cross-check
CBOE = [
    ("3M", "13-week Treasury bill", "^IRX", "3 Mo"),
    ("5Y", "5-year Treasury note", "^FVX", "5 Yr"),
    ("10Y", "10-year Treasury note", "^TNX", "10 Yr"),
    ("30Y", "30-year Treasury bond", "^TYX", "30 Yr"),
]
ORDER = ["3M", "2Y", "5Y", "10Y", "20Y", "30Y"]
# Tenors without a Cboe index: daily closes from FRED (Treasury data) topped up with the newest Treasury curve days
FRED_DAILY = [("2Y", "2-year Treasury note", "DGS2", "2 Yr", "1976-01-01"), ("20Y", "20-year Treasury bond", "DGS20", "20 Yr", "1962-01-01")]
# Older monthly records joined in front of the daily data, oldest first: (source, series, text shown for that stretch)
SHORT = {"TB3MS": "Monthly average (FRED TB3MS)", "GS5": "Monthly average (FRED GS5)", "GS10": "Monthly average (FRED GS10)",
         "GS20": "Monthly average (FRED GS20)", "LTGOVTBD": "Long-term Treasury composite, monthly average",
         "Long Interest Rate": "One figure a year, months filled in on a straight line"}
# Before 1925 there was no 20- or 30-year Treasury yield series; the long-term government bond rate stands in
LONG_GOVT = ("Before 1925, no 20- or 30-year yield series exists: this is the long-term US government bond rate from Robert "
             "Shiller's data (Yale), one figure a year from Homer and Sylla's A History of Interest Rates, with the months "
             "between filled in on a straight line")
DEEP = {
    "3M": [("fred", "TB3MS", "Monthly average 3-month Treasury bill rate (Federal Reserve, FRED TB3MS)")],
    "5Y": [("fred", "GS5", "Monthly average 5-year Treasury yield (Federal Reserve, FRED GS5)")],
    "10Y": [("shiller", "Long Interest Rate", "Long-term interest rate from Robert Shiller's data (Yale): one figure a year from Homer and Sylla's "
                                              "A History of Interest Rates, mostly US government bond yields, with the months between filled in on a straight line"),
            ("fred", "GS10", "Monthly average 10-year Treasury yield (Federal Reserve, FRED GS10)")],
    "20Y": [("shiller", "Long Interest Rate", LONG_GOVT),
            ("fred", "LTGOVTBD", "Monthly average yield on Treasury bonds due in 10 years or more (Federal Reserve long-term composite, FRED LTGOVTBD)"),
            ("fred", "GS20", "Monthly average 20-year Treasury yield (Federal Reserve, FRED GS20)")],
    "30Y": [("shiller", "Long Interest Rate", LONG_GOVT),
            ("fred", "LTGOVTBD", "Before the 30-year bond existed: monthly average yield on Treasury bonds due in 10 years or more (FRED LTGOVTBD)")],
}
# Stretches with no daily data, filled with a monthly stand-in series in the monthly candles
GAP_FILL = {"20Y": ("LTGOVTBD", "The Treasury published no 20-year yield from 1987 to September 1993; this stretch shows the monthly average "
                                "yield on all Treasury bonds due in 10 years or more (FRED LTGOVTBD)")}
GAP_DAYS = 31            # a break longer than this in daily data is a gap, not a holiday
DAILY_YEARS = 3          # daily candles shipped for the last three years; weekly and monthly go back to the start
WICK_CAP = {"i5": 0.5, "i30": 0.75, "d": 1.5}  # a wick longer than this (percentage points) is a bad tick


def _num(v):
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    return x if -1.0 < x < 30.0 else None


def _chart(symbol: str, query: str, num=None) -> dict:
    url = (f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(symbol, safe='')}"
           f"?{query}&includePrePost=false&events=")
    d = fetch_json(url, timeout=45)
    r = (((d.get("chart") or {}).get("result")) or [None])[0] or {}
    ts = r.get("timestamp") or []
    q = (((r.get("indicators") or {}).get("quote")) or [{}])[0]
    cols = [q.get(k) or [] for k in ("open", "high", "low", "close")]
    num = num or _num
    bars = []
    for i, t in enumerate(ts):
        o, hi, lo, c = (num(col[i]) if i < len(col) else None for col in cols)
        if c is None or t is None:
            continue
        bars.append([int(t), o, hi, lo, c])
    meta = r.get("meta") or {}
    return {"bars": bars, "gmtoffset": meta.get("gmtoffset") or 0, "time": meta.get("regularMarketTime"),
            "price": num(meta.get("regularMarketPrice"))}


def clean(bars: list[list], cap: float | None) -> list[list]:
    """Fill a missing open/high/low from the close and trim impossible wicks. Works on [t, o, h, l, c] rows."""
    out = []
    for t, o, hi, lo, c in bars:
        o = c if o is None else o
        top, bot = max(o, c), min(o, c)
        hi = top if hi is None or hi < top or (cap is not None and hi - top > cap) else hi
        lo = bot if lo is None or lo > bot or (cap is not None and bot - lo > cap) else lo
        out.append([t, o, hi, lo, c])
    return out


def to_days(res: dict) -> list[list]:
    """Yahoo daily bars as [iso date, o, h, l, c], one row per exchange-local day."""
    off = res["gmtoffset"]
    rows: list[list] = []
    for t, o, hi, lo, c in res["bars"]:
        day = (EPOCH + dt.timedelta(seconds=t + off)).date().isoformat()
        if rows and rows[-1][0] == day:
            r = rows[-1]
            rows[-1] = [day, r[1] if r[1] is not None else o, max(x for x in (r[2], hi, c) if x is not None),
                        min(x for x in (r[3], lo, c) if x is not None), c]
        else:
            rows.append([day, o, hi, lo, c])
    return rows


def close_only_to_candles(rows: list[list], max_gap: int = 120) -> list[list]:
    """Where a day has only a closing value (o = h = l = c), open it at the previous close so the candle shows
    the day's change. Such candles have no wicks; the page says so. Nothing opens across a gap of more than
    max_gap days (the first value after a gap is shown flat)."""
    out, prev, prev_d = [], None, None
    for d, o, hi, lo, c in rows:
        near = prev_d is not None and (dt.date.fromisoformat(d) - prev_d).days <= max_gap
        if prev is not None and near and o == hi == lo == c:
            o = prev
            hi, lo = max(o, c), min(o, c)
        out.append([d, o, hi, lo, c])
        prev, prev_d = c, dt.date.fromisoformat(d)
    return out


def day_gaps(days: list[list], limit: int = GAP_DAYS) -> list[list]:
    """[last day before, first day after] for each break in daily data longer than `limit` days."""
    return [[a[0], b[0]] for a, b in zip(days, days[1:])
            if (dt.date.fromisoformat(b[0]) - dt.date.fromisoformat(a[0])).days > limit]


def first_real_ohlc(rows: list[list]) -> str | None:
    """First date from which highs and lows are actually recorded (Yahoo's yield history has closes only before 1993)."""
    run = 0
    for i, (d, o, hi, lo, c) in enumerate(rows):
        run = run + 1 if not (o == hi == lo == c) else 0
        if run >= 20:
            return rows[i - 19][0]
    return None


def aggregate(rows: list[list], key) -> list[list]:
    """Daily [iso, o, h, l, c] rows into coarser candles; each candle is dated by its first trading day."""
    out: list[list] = []
    last_k = None
    for d, o, hi, lo, c in rows:
        k = key(d)
        if out and k == last_k:
            b = out[-1]
            b[2], b[3], b[4] = max(b[2], hi), min(b[3], lo), c
        else:
            out.append([d, o, hi, lo, c])
            last_k = k
    return out


def week_key(d: str):
    return dt.date.fromisoformat(d).isocalendar()[:2]


def month_key(d: str):
    return d[:7]


def encode_days(rows: list[list], scale: int = 1000) -> dict | None:
    """Compact columns: day gaps, close changes and open/high/low offsets from the close, in 1/scale of a point
    (thousandths for yields; an encoding with another scale says so in "s")."""
    if not rows:
        return None
    _m = lambda v: int(round(v * scale))  # noqa: E731
    dts, cs, os_, hs, ls = [], [], [], [], []
    prev_d, prev_c = dt.date.fromisoformat(rows[0][0]), 0
    for d, o, hi, lo, c in rows:
        day = dt.date.fromisoformat(d)
        dts.append((day - prev_d).days)
        prev_d = day
        ci = _m(c)
        cs.append(ci - prev_c)
        prev_c = ci
        os_.append(_m(o) - ci)
        hs.append(_m(hi) - ci)
        ls.append(_m(lo) - ci)
    out = {"d0": rows[0][0], "dt": dts, "c": cs, "o": os_, "h": hs, "l": ls}
    if scale != 1000:
        out["s"] = scale
    return out


def encode_intraday(bars: list[list], scale: int = 1000) -> dict | None:
    """Same idea for intraday bars, with minutes since 1970 (UTC)."""
    if not bars:
        return None
    _m = lambda v: int(round(v * scale))  # noqa: E731
    dms, cs, os_, hs, ls = [], [], [], [], []
    prev_m, prev_c = bars[0][0] // 60, 0
    for t, o, hi, lo, c in bars:
        m = t // 60
        dms.append(m - prev_m)
        prev_m = m
        ci = _m(c)
        cs.append(ci - prev_c)
        prev_c = ci
        os_.append(_m(o) - ci)
        hs.append(_m(hi) - ci)
        ls.append(_m(lo) - ci)
    out = {"m0": bars[0][0] // 60, "dm": dms, "c": cs, "o": os_, "h": hs, "l": ls}
    if scale != 1000:
        out["s"] = scale
    return out


def decode_days(enc: dict) -> list[list]:
    """Inverse of encode_days (used by the tests and the weekly report)."""
    out, day, c, k = [], dt.date.fromisoformat(enc["d0"]), 0, enc.get("s", 1000)
    for i in range(len(enc["dt"])):
        day += dt.timedelta(days=enc["dt"][i])
        c += enc["c"][i]
        out.append([day.isoformat(), (c + enc["o"][i]) / k, (c + enc["h"][i]) / k, (c + enc["l"][i]) / k, c / k])
    return out


def et_day(t: int) -> str:
    return to_et(EPOCH + dt.timedelta(seconds=t)).date().isoformat()


def quote(days: list[list], i5: list[list], symbol_time: int | None) -> dict:
    """Latest value, today's change and a few plain facts about where the yield sits."""
    if not days:
        return {}
    session = et_day(i5[-1][0]) if i5 else days[-1][0]
    last = i5[-1][4] if i5 else days[-1][4]
    t_last = i5[-1][0] + 300 if i5 else None
    prev_rows = [r for r in days if r[0] < session]
    prev = prev_rows[-1][4] if prev_rows else None
    today_bar = next((r for r in reversed(days) if r[0] == session), None)
    if i5:
        d_open, d_hi, d_lo = i5[0][1], max(b[2] for b in i5), min(b[3] for b in i5)
    elif today_bar:
        d_open, d_hi, d_lo = today_bar[1], today_bar[2], today_bar[3]
    else:
        d_open = d_hi = d_lo = None
    sday = dt.date.fromisoformat(session)

    def close_on_or_before(target: dt.date):
        r = next((x for x in reversed(days) if x[0] <= target.isoformat()), None)
        return r

    y1 = close_on_or_before(sday - dt.timedelta(days=365))
    ytd = close_on_or_before(dt.date(sday.year - 1, 12, 31))
    m1 = close_on_or_before(sday - dt.timedelta(days=30))
    w1 = close_on_or_before(sday - dt.timedelta(days=7))
    yr = [r for r in days if r[0] > (sday - dt.timedelta(days=365)).isoformat()]
    hi52 = max(yr, key=lambda r: r[4]) if yr else None
    lo52 = min(yr, key=lambda r: r[4]) if yr else None
    # "highest since": the last earlier close at or above today's level, when that is more than a year back
    high_since = low_since = None
    above = next((r for r in reversed(prev_rows) if r[4] >= last), None)
    below = next((r for r in reversed(prev_rows) if r[4] <= last), None)
    if prev_rows and (above is None or above[0] < (sday - dt.timedelta(days=365)).isoformat()):
        high_since = above[0] if above else "start"
    if prev_rows and (below is None or below[0] < (sday - dt.timedelta(days=365)).isoformat()):
        low_since = below[0] if below else "start"
    bp = lambda a, b: None if a is None or b is None else round((a - b) * 100, 1)  # noqa: E731
    return {
        "last": round(last, 3), "session": session,
        "time": iso(EPOCH + dt.timedelta(seconds=t_last)) if t_last else None,
        "quote_time": iso(EPOCH + dt.timedelta(seconds=symbol_time)) if symbol_time else None,
        "prev": round(prev, 3) if prev is not None else None, "chg_bp": bp(last, prev),
        "open": d_open, "high": d_hi, "low": d_lo,
        "w1_bp": bp(last, w1[4] if w1 else None), "m1_bp": bp(last, m1[4] if m1 else None),
        "ytd_bp": bp(last, ytd[4] if ytd else None), "y1_bp": bp(last, y1[4] if y1 else None),
        "hi52": [hi52[0], hi52[4]] if hi52 else None, "lo52": [lo52[0], lo52[4]] if lo52 else None,
        "high_since": high_since, "low_since": low_since,
    }


def tiers(days: list[list], deep: list[list] | None = None, fill: list[list] | None = None, scale: int = 1000) -> dict:
    """Daily candles for the last few years, weekly from the first daily value, and monthly from the oldest record.
    `deep` (older monthly values) goes in front of the monthly candles; `fill` (monthly values) fills gaps in them.
    Where two records meet, the later one opens at the earlier one's last value, so the join has no jump."""
    daily = [r for r in days if r[0] >= (dt.date.fromisoformat(days[-1][0]) - dt.timedelta(days=int(365.25 * DAILY_YEARS))).isoformat()]
    monthly = aggregate(days, month_key)
    first = days[0][0][:7]
    older = [r for r in (deep or []) if r[0][:7] < first]
    have = {r[0][:7] for r in monthly}
    patch = [r for r in (fill or []) if r[0][:7] not in have and r[0][:7] >= first]
    rows = sorted(older + monthly + patch, key=lambda r: r[0])
    joins = {older[-1][0] if older else None} | {r[0] for r in patch}
    for i in range(1, len(rows)):
        if rows[i - 1][0] in joins or rows[i][0] in joins:
            o, c = rows[i - 1][4], rows[i][4]
            d, _, hi, lo, _ = rows[i]
            rows[i] = [d, o, max(hi, o, c), min(lo, o, c), c]
    return {"d": encode_days(daily, scale), "w": encode_days(aggregate(days, week_key), scale), "m": encode_days(rows, scale)}


def deep_history(key: str, before: str, fetched: dict) -> tuple[list[list], list[list]]:
    """Monthly closes older than `before`, as close-only candles, plus the stretches ("eras") they come from,
    as [from, until, text]."""
    rows: dict[str, float] = {}
    eras: list[list] = []
    segs = DEEP.get(key, [])
    for i, (kind, sid, text) in enumerate(segs):
        data = fetched.get(sid) or []
        start_next = None
        if i + 1 < len(segs):
            nxt = fetched.get(segs[i + 1][1]) or []
            start_next = nxt[0][0] if nxt else None
        cut = min(x for x in (before, start_next) if x)
        seg = [(d, v) for d, v in data if d < cut]
        if seg:
            for d, v in seg:
                rows[d[:7] + "-01"] = v
            eras.append([seg[0][0][:7] + "-01", cut, text, SHORT.get(sid, "")])
    monthly = close_only_to_candles([[d, v, v, v, v] for d, v in sorted(rows.items())])
    return monthly, eras


def patch_today(days: list[list], i5: list[list], today: str) -> list[list]:
    """Bring today's daily bar up to date from today's 5-minute bars (already trimmed to one session):
    the high and low widen to cover them and the close becomes the latest one. A session with no daily
    bar yet gets one built from its 5-minute bars. A finished earlier session keeps its own daily bar."""
    if not i5 or not days:
        return days
    s = et_day(i5[-1][0])
    hi, lo, c = max(b[2] for b in i5), min(b[3] for b in i5), i5[-1][4]
    if days[-1][0] == s:
        if s != today:
            return days
        d = days[-1]
        return days[:-1] + [[s, d[1], max(d[2], hi, c), min(d[3], lo, c), c]]
    if days[-1][0] < s:
        return days + [[s, i5[0][1], hi, lo, c]]
    return days


def load(cache: Cache, health: Health, treasury_curve: list[dict], force: bool = False, live_ttl: float = 15,
         slow_ttl: float = 15) -> dict:
    """Everything the Treasury yields page needs. History is cached for 12 hours; today's 5-minute bars refresh
    with prices (live_ttl), the 5-day and 1-month bars every slow_ttl minutes."""
    out = {"built": iso(utcnow()), "order": ORDER, "tenors": {}, "checks": []}
    src = "Yahoo Finance (Treasury yields)"

    def both(sym, key):
        hist, _ = cache.get_or_fetch(f"yields/{key}_daily", 12 * 60, lambda: _daily_history(sym), health, src, force)

        def fast():
            a = _chart(sym, "range=1d&interval=5m")
            return {"i5": a["bars"], "time": a["time"]}

        def slow():
            b = _chart(sym, "range=5d&interval=30m")
            c = _chart(sym, "range=1mo&interval=1d")
            return {"i30": b["bars"], "d1mo": to_days(c)}
        f, _ = cache.get_or_fetch(f"yields/{key}_i5", live_ttl, fast, health, src, force)
        sl, _ = cache.get_or_fetch(f"yields/{key}_slow", slow_ttl, slow, health, src, force)
        lv = {**(sl or {}), **(f or {})} if (f or sl) else None
        return hist, lv
    with ThreadPoolExecutor(max_workers=4) as ex:
        got = list(ex.map(lambda x: both(x[2], x[0]), CBOE))
    for (key, name, sym, col), (hist, lv) in zip(CBOE, got):
        if not hist and not lv:
            continue
        rows = {r[0]: r for r in (hist or [])}
        for r in (lv or {}).get("d1mo", []):
            rows[r[0]] = r
        days = [rows[k] for k in sorted(rows)]
        days = [[d] + clean([[0, o, hi, lo, c]], WICK_CAP["d"])[0][1:] for d, o, hi, lo, c in days]
        ohlc_from = first_real_ohlc(days)
        days = close_only_to_candles(days)
        i5 = clean((lv or {}).get("i5", []), WICK_CAP["i5"])
        if i5:  # keep only the latest session
            s = et_day(i5[-1][0])
            i5 = [b for b in i5 if et_day(b[0]) == s]
            days = patch_today(days, i5, to_et(utcnow()).date().isoformat())
        i30 = clean((lv or {}).get("i30", []), WICK_CAP["i30"])
        out["tenors"][key] = {"name": name, "symbol": sym, "candles": True, "ohlc_from": ohlc_from,
                              "source": f"Cboe yield index {sym} via Yahoo Finance (delayed)",
                              "q": quote(days, i5, (lv or {}).get("time")),
                              "i5": encode_intraday(i5), "i30": encode_intraday(i30), "_cboe_days": days}
        # cross-check the last full day against the Treasury's own par yield curve
        tc = {c["date"]: c["y"].get(col) for c in treasury_curve if c["y"].get(col) is not None}
        same = [d for d in reversed(days[:-1]) if d[0] in tc][:1]
        if same:
            diff = abs(same[0][4] - tc[same[0][0]])
            out["checks"].append({"name": f"{key} yield: Cboe index vs Treasury curve", "ok": diff <= 0.2,
                                  "detail": f"{same[0][4]:.3f} vs {tc[same[0][0]]:.2f} on {same[0][0]} (gap {diff:.2f} pt)"})
    for key, name, sid, col, since in FRED_DAILY:
        got, _ = cache.get_or_fetch(f"yields/{key}_daily", 12 * 60, lambda sid=sid, since=since: _fred_daily(sid, since), health,
                                    "FRED (St. Louis Fed)", force)
        if not got:
            continue
        rows = {d: v for d, v in got}
        for c in treasury_curve:
            v = c["y"].get(col)
            if v is not None:
                rows[c["date"]] = v
        days = close_only_to_candles([[d, v, v, v, v] for d, v in sorted(rows.items())])
        out["tenors"][key] = {"name": name, "symbol": sid, "candles": False, "ohlc_from": None,
                              "source": f"US Treasury par yield curve and FRED series {sid} (daily closes)",
                              "q": quote(days, [], None), "i5": None, "i30": None, "_days": days}
    # older monthly records, joined in front where the daily data stops
    fetched: dict = {}
    for kind, sid in {(k, s_) for segs in DEEP.values() for k, s_, _ in segs}:
        if kind == "fred":
            data, _ = cache.get_or_fetch(f"history/fred_{sid}", 7 * 24 * 60, lambda sid=sid: _fred_monthly(sid), health,
                                         "FRED (St. Louis Fed)", force)
        else:
            from .sources import load_shiller
            data = [[r[0], r[1]] for r in load_shiller(cache, health, force) if r[1] is not None]
        fetched[sid] = data or []
    fill_src = {}
    for key, (sid, _) in GAP_FILL.items():
        data, _ = cache.get_or_fetch(f"history/fred_{sid}", 7 * 24 * 60, lambda sid=sid: _fred_monthly(sid), health,
                                     "FRED (St. Louis Fed)", force)
        fill_src[key] = data or []
    for key, t in out["tenors"].items():
        days = t.pop("_days", None)
        if days is None:
            days = t.pop("_cboe_days")
        deep, eras = deep_history(key, days[0][0], fetched)
        if t["candles"]:
            if t["ohlc_from"] and t["ohlc_from"] > days[0][0]:
                eras.append([days[0][0], t["ohlc_from"], f"Closing yields only before {t['ohlc_from']} ({t['symbol']}): a daily candle "
                                                         "runs from one close to the next and has no wicks; longer candles span the "
                                                         "highest and lowest close", "Built from daily closes"])
        else:
            eras.append([days[0][0], "9999-12-31", f"Closing yields only ({t['symbol']}): a daily candle runs from one close "
                                                   "to the next and has no wicks; longer candles span the highest and lowest close",
                         "Built from daily closes"])
        gaps = day_gaps(days)
        fill = []
        if key in GAP_FILL:
            sid, text = GAP_FILL[key]
            for a, b in gaps:
                seg = [[d, v, v, v, v] for d, v in fill_src.get(key, []) if a[:7] < d[:7] < b[:7]]
                if seg:
                    fill += seg
                    eras.append([seg[0][0], b, text, "Stand-in: long-term Treasury composite"])
        t["eras"] = sorted(eras)
        t["gaps"] = gaps
        t["first"] = deep[0][0] if deep else days[0][0]
        t.update(tiers(days, deep, fill))
    return out


def _daily_history(symbol: str) -> list[list]:
    res = _chart(symbol, f"period1=-1330000000&period2={int(utcnow().timestamp())}&interval=1d")
    rows = to_days(res)
    if len(rows) < 5000:
        raise FetchError(f"only {len(rows)} daily rows returned")
    return rows


def _fred_monthly(sid: str) -> list[list]:
    from .sources import parse_fred_csv
    rows = parse_fred_csv(fetch_text(f"https://fred.stlouisfed.org/graph/fredgraph.csv?id={sid}"))
    if len(rows) < 100:
        raise FetchError(f"only {len(rows)} rows")
    return rows


def _fred_daily(sid: str, since: str) -> list[list]:
    from .sources import parse_fred_csv  # local import: sources imports nothing from here
    rows = parse_fred_csv(fetch_text(f"https://fred.stlouisfed.org/graph/fredgraph.csv?id={sid}&cosd={since}"))
    if len(rows) < 1000:
        raise FetchError(f"only {len(rows)} rows")
    return rows


# ---------------------------------------------------------------- Treasury auctions (TreasuryDirect)

def _hhmm(s: str | None) -> str | None:
    """'01:00 PM' -> '13:00'"""
    if not s:
        return None
    try:
        t = dt.datetime.strptime(s.strip().upper(), "%I:%M %p")
    except ValueError:
        return None
    return t.strftime("%H:%M")


def auction(x: dict) -> dict | None:
    kind = x.get("type") or x.get("securityType")
    date = (x.get("auctionDate") or x.get("competitiveAuctionCloseDate") or "")[:10]
    if not kind or not date:
        return None
    term = x.get("originalSecurityTerm") or x.get("securityTerm") or ""
    label = term.lower()
    noun = {"Note": "note", "Bond": "bond", "Bill": "bill", "TIPS": "TIPS", "FRN": "floating-rate note", "CMB": "cash-management bill"}.get(kind, kind)
    reopen = (x.get("reopening") or "") == "Yes"

    def f(k):
        try:
            return float(x.get(k)) if x.get(k) not in (None, "") else None
        except (TypeError, ValueError):
            return None
    return {"date": date, "time_et": _hhmm(x.get("closingTimeCompetitive") or x.get("competitiveAuctionCloseTime")),
            "kind": kind, "term": x.get("securityTerm"), "title": f"{label} {noun}".strip() + (" (reopening)" if reopen else ""),
            "amount": f("offeringAmount"), "high_yield": f("highYield"), "bid_to_cover": f("bidToCoverRatio"),
            "cusip": x.get("cusip")}


def load_auctions(cache: Cache, health: Health, force: bool = False) -> dict:
    def get():
        base = "https://www.treasurydirect.gov/TA_WS/securities/"
        up = fetch_json(base + "upcoming?format=json", timeout=30)
        done = fetch_json(base + "auctioned?format=json&days=45", timeout=30)
        return {"upcoming": [a for a in map(auction, up) if a], "recent": [a for a in map(auction, done) if a]}
    data, _ = cache.get_or_fetch("treasury/auctions", 60, get, health, "TreasuryDirect (auctions)", force)
    data = data or {"upcoming": [], "recent": []}
    keep = lambda a: a["kind"] in ("Note", "Bond", "TIPS", "FRN")  # noqa: E731 - bills are weekly routine
    return {"upcoming": sorted((a for a in data["upcoming"] if keep(a)), key=lambda a: a["date"]),
            "recent": sorted((a for a in data["recent"] if keep(a)), key=lambda a: a["date"], reverse=True)}
