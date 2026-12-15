"""Turn raw observations into the numbers people read. Pure functions; no network."""
from __future__ import annotations

import bisect
import calendar
import datetime as dt
import statistics

from . import config

D = dt.date


def day(s: str) -> dt.date:
    return dt.date.fromisoformat(s[:10])


EPOCH = dt.datetime(1970, 1, 1, tzinfo=dt.timezone.utc)


def from_ts(ts: float) -> dt.datetime:
    """Unix seconds to UTC datetime; works for dates before 1970 on Windows too."""
    return EPOCH + dt.timedelta(seconds=ts)


def infer_freq(rows: list[list]) -> str:
    if len(rows) < 3:
        return "M"
    tail = rows[-60:]
    gaps = [(day(b[0]) - day(a[0])).days for a, b in zip(tail, tail[1:])]
    g = statistics.median(gaps)
    return "D" if g <= 3 else "W" if g <= 9 else "M" if g <= 40 else "Q"


MAX_AGE = {"D": 7, "W": 16, "M": 100, "Q": 215}
RELEASE_LAG = {"D": 0, "W": 3, "M": 35, "Q": 95}


def on_or_before(rows: list[list], when: str, tol_days: int | None = None):
    """The last [date, value] at or before a date (optionally no more than tol_days earlier)."""
    i = bisect.bisect_right(rows, [when, float("inf")]) - 1
    if i < 0:
        return None
    if tol_days is not None and (day(when) - day(rows[i][0])).days > tol_days:
        return None
    return rows[i]


def shift_months(d: dt.date, n: int) -> dt.date:
    """The same day n months earlier (clipped to the month's last day)."""
    y, m = divmod(d.month - 1 - n, 12)
    year, month = d.year + y, m + 1
    return dt.date(year, month, min(d.day, calendar.monthrange(year, month)[1]))


def pct_change_series(rows: list[list], freq: str, months: int) -> list[list]:
    """Percent change over N months for each observation (exact period match for monthly/quarterly)."""
    out = []
    if freq in ("M", "Q"):
        idx = {r[0][:7]: r[1] for r in rows}
        for d0, v in rows:
            base = idx.get(shift_months(day(d0), months).isoformat()[:7])
            if base:
                out.append([d0, (v / base - 1) * 100])
    else:
        tol = 10 if freq == "W" else 7
        for d0, v in rows:
            b = on_or_before(rows, (day(d0) - dt.timedelta(days=round(months * 30.44))).isoformat(), tol)
            if b and b[1]:
                out.append([d0, (v / b[1] - 1) * 100])
    return out


def annualized(rows: list[list], months: int):
    """Annualized percent change over the last N months for a monthly index."""
    if not rows:
        return None
    last_d, last_v = rows[-1]
    base = on_or_before(rows, shift_months(day(last_d), months).isoformat(), 3)
    if not base or not base[1] or base[0][:7] != shift_months(day(last_d), months).isoformat()[:7]:
        return None
    return ((last_v / base[1]) ** (12 / months) - 1) * 100


def window(rows: list[list], end: str, years: float) -> list[list]:
    start = (day(end) - dt.timedelta(days=round(365.25 * years))).isoformat()
    lo = bisect.bisect_left(rows, [start])
    hi = bisect.bisect_right(rows, [end, float("inf")])
    return rows[lo:hi]


def pct_span(rows: list[list], years: float = 10) -> float | None:
    """How many years the percentile window really covers (some FRED series keep only three years)."""
    if not rows:
        return None
    w = window(rows, rows[-1][0], years)
    if len(w) < 12:
        return None
    return round((day(w[-1][0]) - day(w[0][0])).days / 365.25, 1)


def percentile(rows: list[list], years: float = 10) -> float | None:
    """Percentile rank (0-100) of the last value among the last N years of values."""
    if not rows:
        return None
    w = window(rows, rows[-1][0], years)
    if len(w) < 12:
        return None
    last = rows[-1][1]
    below = sum(1 for _, v in w if v < last)
    equal = sum(1 for _, v in w if v == last)
    return round((below + 0.5 * equal) / len(w) * 100, 1)


def extreme_since(rows: list[list], min_days: int = 365) -> dict | None:
    """'Highest since' / 'lowest since': the last date the series was at least this high (low)."""
    if len(rows) < 3:
        return None
    last_d, last_v = rows[-1]
    hi = lo = None
    for d0, v in reversed(rows[:-1]):
        if hi is None and v >= last_v:
            hi = d0
        if lo is None and v <= last_v:
            lo = d0
        if hi and lo:
            break
    span = (day(last_d) - day(rows[0][0])).days
    if hi is None and span >= min_days:
        return {"kind": "highest", "since": None, "since_start": rows[0][0]}
    if lo is None and span >= min_days:
        return {"kind": "lowest", "since": None, "since_start": rows[0][0]}
    if hi and (day(last_d) - day(hi)).days >= min_days:
        return {"kind": "highest", "since": hi}
    if lo and (day(last_d) - day(lo)).days >= min_days:
        return {"kind": "lowest", "since": lo}
    return None


def r(x, n=2):
    return None if x is None else round(x, n)


def fred_stats(s: config.Series, rows: list[list], today: dt.date, stale_fetch: bool) -> dict:
    freq = infer_freq(rows)
    last_d, last_v = rows[-1]
    age = (today - day(last_d)).days
    out = {"id": s.id, "name": s.name, "page": s.page, "kind": s.kind, "unit": s.unit, "dp": s.dp, "freq": freq,
           "date": last_d, "age_days": age, "stale": age > (s.max_age or MAX_AGE[freq]),
           # a failed refresh keeps the last good copy; it is reported on the Sources page, and the series counts as
           # late only when that copy is older than its release cycle allows
           "fetch_failed": bool(stale_fetch),
           "valid": s.lo <= last_v <= s.hi, "source": "FRED", "url": f"https://fred.stlouisfed.org/series/{s.id}"}
    if s.kind == "index":
        yoy = pct_change_series(rows, freq, 12)
        has = bool(yoy) and yoy[-1][0] == last_d
        out.update({
            "value": r(yoy[-1][1]) if has else None,
            "value_note": None if has else "12-month base period missing",
            "prev": r(yoy[-2][1]) if has and len(yoy) > 1 else None,
            "level": r(last_v, 3),
            "ann3": r(annualized(rows, 3)) if freq == "M" else None,
            "ann6": r(annualized(rows, 6)) if freq == "M" else None,
            "pct10": percentile(yoy) if has else None,
            "since": extreme_since(yoy) if has else None,
            "display": "yoy",
        })
        hist = yoy
    elif s.kind == "change":
        ch = [[b[0], (b[1] - a[1])] for a, b in zip(rows, rows[1:])]
        out.update({
            "value": r(ch[-1][1], 0) if ch else None,
            "prev": r(ch[-2][1], 0) if len(ch) > 1 else None,
            "avg3": r(sum(c for _, c in ch[-3:]) / 3, 0) if len(ch) >= 3 else None,
            "level": r(last_v, 0),
            "pct10": percentile(ch),
            "since": extreme_since(ch),
            "display": "change",
        })
        hist = ch
    else:
        sc = s.scale
        prev = rows[-2][1] if len(rows) > 1 else None
        y1 = on_or_before(rows, (day(last_d) - dt.timedelta(days=365)).isoformat(), 40 if freq in ("M", "Q") else 10)
        out.update({
            "value": r(last_v * sc, 4),
            "prev": r(prev * sc, 4) if prev is not None else None,
            "chg": r((last_v - prev) * sc, 4) if prev is not None else None,
            "chg_1y": r((last_v - y1[1]) * sc, 4) if y1 else None,
            "pct10": percentile(rows),
            "since": extreme_since(rows),
            "display": "level",
        })
        hist = rows
    out["prev_date"] = rows[-2][0] if len(rows) > 1 else None
    out["pct_years"] = pct_span(hist) if out.get("pct10") is not None else None
    out["_hist"] = hist
    return out


# ---------------------------------------------------------------- markets

def market_stats(sym: str, rec: dict, group: str) -> dict | None:
    closes = rec.get("closes") or []
    price = rec.get("price")
    if price is None and closes:
        price = closes[-1][1]
    if price is None:
        return None
    off = rec.get("gmtoffset") or 0
    t = rec.get("time")
    pdate = from_ts(t + off).date().isoformat() if t else closes[-1][0]
    prior = [c for c in closes if c[0] < pdate]
    series = prior + [[pdate, price]]
    prev = prior[-1][1] if prior else None

    def chg(days, tol=7):
        b = on_or_before(series, (day(pdate) - dt.timedelta(days=days)).isoformat(), tol)
        return (price / b[1] - 1) * 100 if b and b[1] else None

    ytd_b = on_or_before(series, f"{day(pdate).year - 1}-12-31", 10)
    w3 = window(series, pdate, 3)
    pk_d, pk = max(w3, key=lambda x: x[1]) if w3 else (pdate, price)
    since_pk = [c for c in w3 if c[0] >= pk_d] if w3 else []
    lo_d, lo = min(since_pk, key=lambda x: x[1]) if since_pk else (pdate, price)
    first_trade = rec.get("first_trade")
    listed_recently = bool(first_trade) and (day(pdate) - from_ts(first_trade).date()).days < 730
    base = series[0] if listed_recently else on_or_before(series, (day(pdate) - dt.timedelta(days=730)).isoformat(), 7)
    closes200 = [c for _, c in series[-200:]]
    ma200 = sum(closes200) / len(closes200) if len(closes200) >= 200 else None
    path = [round(c, 4) for _, c in series[-520:][::5]]
    return {
        "sym": sym, "name": config.MARKET_NAME.get(sym, sym), "group": group, "currency": rec.get("currency"),
        "type": rec.get("type"), "price": r(price, 4), "date": pdate, "time": t, "prev": r(prev, 4),
        "day": r((price / prev - 1) * 100) if prev else None,
        "w1": r(chg(7, 5)), "m1": r(chg(30)), "m3": r(chg(91)), "ytd": r((price / ytd_b[1] - 1) * 100) if ytd_b else None,
        "y1": r(chg(365)), "y2": r(chg(730)) if not listed_recently else None,
        "peak": r(pk, 4), "peak_date": pk_d, "off_peak": r((price / pk - 1) * 100),
        # lowest close since that peak, the bounce off it, and the gain still needed to get back to the peak
        "low": r(lo, 4), "low_date": lo_d, "up_from_low": r((price / lo - 1) * 100) if lo else None,
        "to_peak": r((pk / price - 1) * 100) if price else None,
        "base": r(base[1], 4) if base else None, "base_date": base[0] if base else None,
        "base_kind": "listing" if listed_recently else "2y",
        "ma200": r(ma200, 4), "above200": (price > ma200) if ma200 else None,
        "path": path, "_series": series,
    }


def basket(stats: dict, symbols: list[str]) -> list[list]:
    """Equal-weight index (start = 100) over the dates all members share, forward-filled across holidays."""
    members = [stats[s]["_series"] for s in symbols if s in stats and stats[s].get("_series")]
    if not members:
        return []
    start = max(m[0][0] for m in members)
    dates = sorted({d for m in members for d, _ in m if d >= start})
    out, cur = [], [None] * len(members)
    ptr = [0] * len(members)
    base = [on_or_before(m, start)[1] for m in members]
    for d0 in dates:
        for i, m in enumerate(members):
            while ptr[i] < len(m) and m[ptr[i]][0] <= d0:
                cur[i] = m[ptr[i]][1]
                ptr[i] += 1
        if all(c is not None for c in cur):
            out.append([d0, round(sum(c / b * 100 for c, b in zip(cur, base)) / len(members), 3)])
    return out


def drawdown(rows: list[list], years: float = 3) -> tuple[float | None, str | None]:
    if not rows:
        return None, None
    w = window(rows, rows[-1][0], years)
    pk_d, pk = max(w, key=lambda x: x[1])
    return round((rows[-1][1] / pk - 1) * 100, 2), pk_d


def thin(rows: list[list], max_points: int = 400) -> list[list]:
    """Downsample a long daily series for charts (keeps the last point)."""
    if len(rows) <= max_points:
        return rows
    step = len(rows) / max_points
    out = [rows[int(i * step)] for i in range(max_points)]
    if out[-1] != rows[-1]:
        out.append(rows[-1])
    return out
