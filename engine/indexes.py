"""Stock indexes over their whole record, for the Indices page: the S&P 500 (with Robert Shiller's monthly figures back
to 1871), the Dow Jones Industrial Average (with MeasuringWorth's daily closes back to its first day in 1896), the
Nasdaq Composite (from its start in 1971) and the Nasdaq-100. Candles from Yahoo Finance's chart service, the same
way as the Treasury yields (engine/yields.py). Keyless; rule-based; no AI."""
from __future__ import annotations

import csv
import datetime as dt
import gzip
import urllib.parse
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from . import yields as Y
from .util import Cache, FetchError, Health, fetch_json, iso, to_et, utcnow

SCALE = 100  # index points are shipped in hundredths
DOW_FILE = Path(__file__).with_name("data") / "dow_1896_1991.csv.gz"
DOW_CREDIT = ("Samuel H. Williamson, ‘Daily Closing Value of the Dow Jones Average, 1885 to Present,’ MeasuringWorth "
              "(measuringworth.com/DJA), used with credit for non-profit educational use")

INDEXES = [
    {"key": "SPX", "name": "S&P 500", "symbol": "^GSPC", "deep": "shiller", "fut": ("ES=F", "E-mini S&P 500 futures (ES)")},
    {"key": "DJI", "name": "Dow Jones Industrial Average", "symbol": "^DJI", "deep": "dow", "fut": ("YM=F", "E-mini Dow futures (YM)")},
    {"key": "IXIC", "name": "Nasdaq Composite", "symbol": "^IXIC"},
    {"key": "NDX", "name": "Nasdaq-100", "symbol": "^NDX", "fut": ("NQ=F", "E-mini Nasdaq-100 futures (NQ)")},
]
ORDER = [x["key"] for x in INDEXES]
# where the record and each index really begin, for the page's notes (fixed reference facts)
STARTS = {
    "SPX": "The S&P 500 itself began on March 4, 1957. Before that the daily figures are Standard & Poor’s earlier "
           "90-stock index, and before December 1927 Robert Shiller’s monthly series, which uses the Cowles "
           "Commission’s stock index before 1926.",
    "DJI": "Charles Dow first published the Dow Jones Industrial Average on May 26, 1896, with 12 companies; it has "
           "had 30 since 1928.",
    "IXIC": "The Nasdaq Composite started on February 5, 1971, at 100.",
    "NDX": "The Nasdaq-100 started in 1985; Yahoo Finance’s daily record of it begins on October 1, 1985.",
}
WICK = {"i5": 0.03, "i30": 0.05, "d": 0.25}  # a wick further than this share beyond the candle body is a bad tick
DAILY_MIN_ROWS = 2000


def _price(v):
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    return x if 0.0 < x < 1e7 else None


def clean(bars: list[list], cap: float | None) -> list[list]:
    """Like yields.clean, but the cap is a share of the price: index points have no fixed scale."""
    out = []
    for t, o, hi, lo, c in bars:
        o = c if o is None else o
        top, bot = max(o, c), min(o, c)
        hi = top if hi is None or hi < top or (cap is not None and hi > top * (1 + cap)) else hi
        lo = bot if lo is None or lo > bot or (cap is not None and lo < bot * (1 - cap)) else lo
        out.append([t, o, hi, lo, c])
    return out


def _daily(symbol: str) -> list[list]:
    res = Y._chart(symbol, f"period1=-1330000000&period2={int(utcnow().timestamp())}&interval=1d", num=_price)
    rows = Y.to_days(res)
    if len(rows) < DAILY_MIN_ROWS:
        raise FetchError(f"only {len(rows)} daily rows returned")
    return rows


def _future(symbol: str) -> dict:
    """Latest price of an index futures contract (they trade nearly around the clock) and its previous close."""
    d = fetch_json(f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(symbol, safe='')}"
                   "?range=1d&interval=5m&includePrePost=false&events=", timeout=30)
    meta = ((((d.get("chart") or {}).get("result")) or [None])[0] or {}).get("meta") or {}
    price, prev = _price(meta.get("regularMarketPrice")), _price(meta.get("chartPreviousClose") or meta.get("previousClose"))
    if price is None:
        raise FetchError("no price")
    return {"price": price, "prev": prev, "time": meta.get("regularMarketTime")}


def read_dow(path: Path = DOW_FILE) -> list[list]:
    """The Dow's daily closes from its first day to the end of 1991 (MeasuringWorth), shipped with the program
    because the record never changes and the service is slow to export it. [iso date, close] rows."""
    try:
        with gzip.open(path, "rt", encoding="utf-8", newline="") as f:
            rows = [[r["date"], float(r["close"])] for r in csv.DictReader(f)]
    except (OSError, ValueError, KeyError):
        return []
    return [r for r in rows if r[1] > 0]


def quote(days: list[list], i5: list[list], symbol_time: int | None) -> dict:
    """Latest level, today's change and plain facts: changes over a week, a month, the year and a year, the
    52-week range, and the record close with how far below it the index is now."""
    if not days:
        return {}
    session = Y.et_day(i5[-1][0]) if i5 else days[-1][0]
    last = i5[-1][4] if i5 else days[-1][4]
    t_last = i5[-1][0] + 300 if i5 else None
    prev_rows = [r for r in days if r[0] < session]
    prev = prev_rows[-1][4] if prev_rows else None
    sday = dt.date.fromisoformat(session)

    def back(target: dt.date):
        return next((x for x in reversed(days) if x[0] <= target.isoformat()), None)

    def pct(a, b):
        return None if a is None or not b else round((a / b - 1) * 100, 2)
    y1, ytd = back(sday - dt.timedelta(days=365)), back(dt.date(sday.year - 1, 12, 31))
    m1, w1 = back(sday - dt.timedelta(days=30)), back(sday - dt.timedelta(days=7))
    yr = [r for r in days if r[0] > (sday - dt.timedelta(days=365)).isoformat()]
    rec = max(days, key=lambda r: r[4])
    today_bar = next((r for r in reversed(days) if r[0] == session), None)
    return {
        "last": round(last, 2), "session": session,
        "time": iso(Y.EPOCH + dt.timedelta(seconds=t_last)) if t_last else None,
        "quote_time": iso(Y.EPOCH + dt.timedelta(seconds=symbol_time)) if symbol_time else None,
        "prev": round(prev, 2) if prev is not None else None,
        "chg": round(last - prev, 2) if prev is not None else None, "chg_pct": pct(last, prev),
        "open": today_bar[1] if today_bar else None, "high": today_bar[2] if today_bar else None,
        "low": today_bar[3] if today_bar else None,
        "w1": pct(last, w1[4] if w1 else None), "m1": pct(last, m1[4] if m1 else None),
        "ytd": pct(last, ytd[4] if ytd else None), "y1": pct(last, y1[4] if y1 else None),
        "hi52": [max(yr, key=lambda r: r[4])[0], round(max(r[4] for r in yr), 2)] if yr else None,
        "lo52": [min(yr, key=lambda r: r[4])[0], round(min(r[4] for r in yr), 2)] if yr else None,
        "record": [rec[0], round(rec[4], 2)], "off_record": pct(last, rec[4]),
    }


def falls(points: list[list], threshold: float = -20.0) -> list[dict]:
    """Every fall of `threshold` percent or more from a record close: the record, the lowest close before the
    record was regained, and the day it was regained (None while it has not been). Points are [iso, value]."""
    out: list[dict] = []
    if not points:
        return out
    peak = low = points[0]
    deep_enough = False
    for p in points[1:]:
        if p[1] >= peak[1]:
            if deep_enough:
                out.append(_fall(peak, low, p))
            peak = low = p
            deep_enough = False
        elif p[1] < low[1]:
            low = p
            deep_enough = deep_enough or (low[1] / peak[1] - 1) * 100 <= threshold
    if deep_enough:
        out.append(_fall(peak, low, None))
    return out


def _months(a: str, b: str) -> int:
    da, db = dt.date.fromisoformat(a), dt.date.fromisoformat(b)
    return (db.year - da.year) * 12 + db.month - da.month


def _fall(peak, low, back) -> dict:
    return {"peak": peak[0], "peak_v": round(peak[1], 2), "low": low[0], "low_v": round(low[1], 2),
            "fall": round((low[1] / peak[1] - 1) * 100, 1), "months_down": _months(peak[0], low[0]),
            "back": back[0] if back else None, "months_back": _months(peak[0], back[0]) if back else None}


def years(points: list[list]) -> list[list]:
    """[year, last value of the year, change from the year before (percent)] for every year in the record, the
    current one included (its change is so far this year). Where the record is monthly averages (the S&P 500
    before 1928), a year ends with its December average."""
    last_of: dict[int, float] = {}
    for d, v in points:
        last_of[int(d[:4])] = v
    out, prev = [], None
    for y in sorted(last_of):
        v = last_of[y]
        out.append([y, round(v, 2), round((v / prev - 1) * 100, 1) if prev else None])
        prev = v
    return out


def load(cache: Cache, health: Health, shiller: list[list] | None, force: bool = False, live_ttl: float = 15,
         slow_ttl: float = 15) -> dict:
    """Everything the Indices page needs. History is cached for 12 hours; today's 5-minute bars refresh with
    prices (live_ttl), the 5-day and 1-month bars every slow_ttl minutes."""
    out = {"built": iso(utcnow()), "order": ORDER, "indexes": {}, "checks": []}
    src = "Yahoo Finance (index history)"

    def both(ix):
        sym, key = ix["symbol"], ix["key"]
        hist, _ = cache.get_or_fetch(f"indexes/{key}_daily", 12 * 60, lambda: _daily(sym), health, src, force)

        def fast():
            a = Y._chart(sym, "range=1d&interval=5m", num=_price)
            return {"i5": a["bars"], "time": a["time"]}

        def slow():
            b = Y._chart(sym, "range=5d&interval=30m", num=_price)
            c = Y._chart(sym, "range=1mo&interval=1d", num=_price)
            return {"i30": b["bars"], "d1mo": Y.to_days(c)}
        f, _ = cache.get_or_fetch(f"indexes/{key}_i5", live_ttl, fast, health, src, force)
        sl, _ = cache.get_or_fetch(f"indexes/{key}_slow", slow_ttl, slow, health, src, force)
        if ix.get("fut"):
            fu, _ = cache.get_or_fetch(f"indexes/{key}_fut", live_ttl, lambda: _future(ix["fut"][0]), health,
                                       "Yahoo Finance (index futures)", force)
        else:
            fu = None
        lv = {**(sl or {}), **(f or {})} if (f or sl) else None
        return hist, lv, fu
    with ThreadPoolExecutor(max_workers=4) as ex:
        got = list(ex.map(both, INDEXES))
    dow = read_dow()
    sp_monthly = [[r[0][:7] + "-01", r[4]] for r in (shiller or []) if len(r) > 4 and r[4]]
    today = to_et(utcnow()).date().isoformat()
    for ix, (hist, lv, fu) in zip(INDEXES, got):
        key, sym = ix["key"], ix["symbol"]
        if not hist and not lv:
            continue
        rows = {r[0]: r for r in (hist or [])}
        for r in (lv or {}).get("d1mo", []):
            rows[r[0]] = r
        days = [rows[k] for k in sorted(rows)]
        days = [[d] + clean([[0, o, hi, lo, c]], WICK["d"])[0][1:] for d, o, hi, lo, c in days]
        yahoo_first = days[0][0]
        eras: list[list] = []
        if ix.get("deep") == "dow" and dow:
            older = [[d, v, v, v, v] for d, v in dow if d < yahoo_first]
            if older:
                ratio = days[0][4] / older[-1][4]
                out["checks"].append({"name": "Dow: MeasuringWorth’s last 1991 close vs Yahoo’s first 1992 close",
                                      "ok": 0.97 <= ratio <= 1.03,
                                      "detail": f"{older[-1][4]:,.2f} on {older[-1][0]} vs {days[0][4]:,.2f} on {days[0][0]}"})
                eras.append([older[0][0], yahoo_first, "Daily closes from MeasuringWorth (" + DOW_CREDIT + "). A candle runs "
                             "from one close to the next and has no wicks", "MeasuringWorth daily closes"])
                eras.append([older[0][0], "1914-12-12", "Before December 1914 the figures are scaled to join the 20-stock "
                             "average of 1916, so the record has no false drop when the market reopened: the first published "
                             "close, 40.94 on May 26, 1896, shows here as 31.58, and 100 in January 1906 as about 75. Before "
                             "October 7, 1896 MeasuringWorth uses the single Dow Jones Average. The New York Stock Exchange was "
                             "closed from July 31 to December 11, 1914, at the start of World War I",
                             "Scaled early figures"])
                days = older + days
        ohlc_from = Y.first_real_ohlc(days)
        days = Y.close_only_to_candles(days)
        i5 = clean((lv or {}).get("i5", []), WICK["i5"])
        if i5:
            s = Y.et_day(i5[-1][0])
            i5 = [b for b in i5 if Y.et_day(b[0]) == s]
            days = Y.patch_today(days, i5, today)
        i30 = clean((lv or {}).get("i30", []), WICK["i30"])
        deep: list[list] = []
        if ix.get("deep") == "shiller" and sp_monthly:
            seg = [[d, v] for d, v in sp_monthly if d[:7] < days[0][0][:7]]
            if seg:
                deep = Y.close_only_to_candles([[d, v, v, v, v] for d, v in seg])
                eras.append([seg[0][0], days[0][0], "Monthly averages of daily closes for the S&P Composite as compiled by "
                             "Robert Shiller (Yale), which uses the Cowles Commission’s stock index before 1926",
                             "Monthly averages (Shiller)"])
                gap = days[0][4] / seg[-1][1]
                out["checks"].append({"name": "S&P 500: Shiller’s 1927 monthly average vs Yahoo’s first close",
                                      "ok": 0.9 <= gap <= 1.1, "detail": f"{seg[-1][1]:.2f} ({seg[-1][0][:7]}) vs {days[0][4]:.2f} on {days[0][0]}"})
        if ohlc_from and ohlc_from > yahoo_first:
            eras.append([yahoo_first, ohlc_from, f"Closing values only before {ohlc_from} ({sym}): a daily candle runs "
                         "from one close to the next and has no wicks; longer candles span the highest and lowest close",
                         "Built from daily closes"])
        points = [[d, v] for d, _, _, _, v in deep] + [[d, c] for d, _, _, _, c in days]
        t = {"name": ix["name"], "symbol": sym, "start_note": STARTS.get(key, ""), "ohlc_from": ohlc_from,
             "source": f"{sym} via Yahoo Finance (delayed)", "q": quote(days, i5, (lv or {}).get("time")),
             "i5": Y.encode_intraday(i5, SCALE), "i30": Y.encode_intraday(i30, SCALE),
             "eras": sorted(eras), "gaps": Y.day_gaps(days), "first": (deep or days)[0][0],
             "first_value": round((deep or days)[0][4], 2),
             "falls": falls(points), "years": years(points),
             "fut": ({"symbol": ix["fut"][0], "name": ix["fut"][1], "price": round(fu["price"], 2),
                      "chg_pct": round((fu["price"] / fu["prev"] - 1) * 100, 2) if fu.get("prev") else None,
                      "time": iso(Y.EPOCH + dt.timedelta(seconds=fu["time"])) if fu.get("time") else None} if fu else None)}
        t.update(Y.tiers(days, deep, None, SCALE))
        out["indexes"][key] = t
    return out
