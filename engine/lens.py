"""The long lens: today's market next to every month since 1881, by fixed rules. No AI, no fitted model.

1. Describe every month since 1881 with five readings (MEASURES), using Robert Shiller's monthly data (S&P 500
   monthly average prices, earnings, CPI and the long-term interest rate) and FRED.
2. Put each reading in standard units and find the past months closest to today, every reading weighted equally.
   The last two years are left out, and picks are at least two years apart, so each is a separate episode.
3. Show today and each match side by side: the same readings, what the S&P 500 did next, and the economic events
   around it (a fixed list of dated events in config.LONG_EVENTS).

S&P 500 readings here use monthly average prices, the only kind that reach back to 1871, so drops look smaller
than they did at the worst daily close.
"""
from __future__ import annotations

import datetime as dt
import math

from . import config
from .odds import madd, mlabel, quantile

MEASURES = [  # key, label, unit, decimals
    ("cape", "Price to 10-year average earnings (CAPE)", "x", 1),
    ("rate", "Long-term interest rate (10-year)", "%", 2),
    ("infl", "Inflation over 12 months", "%", 1),
    ("mom12", "S&P 500 change over 12 months", "%", 1),
    ("dd", "S&P 500 below its record", "%", 1),
]
EXTRAS = [
    ("real", "Long-term rate minus inflation", "pt", 2),
    ("earn", "Company earnings over 12 months", "%", 0),
    ("policy", "Policy rate (fed funds; discount rate before mid-1954)", "%", 2),
    ("unrate", "Unemployment rate", "%", 1),
    ("curve", "10-year minus 3-month Treasury yield", "pt", 2),
]
K = 5            # closest matches shown
SEP = 24         # months between two matches
RECENT = 24      # the last two years cannot be a match
WIN = 36         # months before and after shown in the paths
PEAKS = [("1929-09", "The 1929 peak"), ("1937-03", "The 1937 peak"), ("1966-02", "The 1966 peak"), ("1973-01", "The 1973 peak"),
         ("1987-08", "The 1987 peak"), ("2000-03", "The 2000 peak"), ("2007-10", "The 2007 peak"), ("2022-01", "The 2022 peak")]


def _bym(rows) -> dict:
    return {r[0][:7]: float(r[1]) for r in rows or [] if r[1] is not None}


def _r(v, dp=1):
    return None if v is None else round(v, dp)


def table(shiller: list, fred: dict) -> dict:
    """Month -> readings, from 1871."""
    sp, cape, rate, cpi, earn = {}, {}, {}, {}, {}
    for r in shiller or []:
        m = r[0][:7]
        lr, pe, e, p, c = r[1:6]
        if lr is not None:
            rate[m] = lr
        if pe is not None:
            cape[m] = pe
        if e is not None:
            earn[m] = e
        if p is not None:
            sp[m] = p
        if c is not None:
            cpi[m] = c
    F = {k: _bym(v) for k, v in (fred or {}).items()}
    rate.update(F.get("GS10", {}))
    cpi_f = F.get("CPIAUCNS", {})
    ff, disc, un, tb3 = F.get("FEDFUNDS", {}), F.get("M13009USM156NNBR", {}), F.get("UNRATE", {}), F.get("TB3MS", {})
    T: dict[str, dict] = {}
    top = 0.0
    for m in sorted(sp):
        top = max(top, sp[m])
        p12 = sp.get(madd(m, -12))
        c0, c12 = (cpi_f.get(m), cpi_f.get(madd(m, -12))) if m >= "1920-01" else (cpi.get(m), cpi.get(madd(m, -12)))
        infl = (c0 / c12 - 1) * 100 if c0 and c12 else None
        e0, e12 = earn.get(m), earn.get(madd(m, -12))
        v = {"sp": sp[m], "cape": cape.get(m), "rate": rate.get(m), "infl": infl,
             "mom12": (sp[m] / p12 - 1) * 100 if p12 else None, "dd": (sp[m] / top - 1) * 100,
             "earn": (e0 / e12 - 1) * 100 if e0 and e12 and e12 > 0 else None,
             "policy": ff.get(m) if m >= "1954-07" else disc.get(m), "unrate": un.get(m),
             "curve": rate[m] - tb3[m] if m in rate and m in tb3 else None}
        v["real"] = v["rate"] - infl if v["rate"] is not None and infl is not None else None
        T[m] = v
    return T


def now_values(T: dict, spx_daily: list, fred_rows: dict, fred: dict, today: dt.date) -> tuple[dict, dict]:
    """Today's readings from the freshest data, on the same footing as the history (monthly average prices)."""
    cur = today.isoformat()[:7]
    v, asof = {}, {}
    this = [c for d, c in spx_daily if d[:7] == cur]
    recent = this if len(this) >= 5 else [c for _, c in spx_daily[-21:]]
    if recent:
        avg = sum(recent) / len(recent)
        prior = [x["sp"] for m, x in T.items() if m < cur]
        top = max(prior + [avg]) if prior else avg
        y = T.get(madd(cur, -12))
        v["mom12"] = (avg / y["sp"] - 1) * 100 if y else None
        v["dd"] = (avg / top - 1) * 100
        v["sp"] = avg
        asof["mom12"] = asof["dd"] = spx_daily[-1][0]
    capes = [m for m in T if T[m]["cape"] is not None]
    if capes:
        m = max(capes)
        v["cape"], asof["cape"] = T[m]["cape"], m + "-01"
    d10 = fred_rows.get("DGS10") or []
    if d10:
        v["rate"], asof["rate"] = d10[-1][1], d10[-1][0]
    infl = [m for m in T if T[m]["infl"] is not None]
    if infl:
        m = max(infl)
        v["infl"], asof["infl"] = T[m]["infl"], m + "-01"
    if v.get("rate") is not None and v.get("infl") is not None:
        v["real"], asof["real"] = v["rate"] - v["infl"], asof["infl"]
    ern = [m for m in T if T[m]["earn"] is not None]
    if ern:
        m = max(ern)
        v["earn"], asof["earn"] = T[m]["earn"], m + "-01"
    for key, sid in (("policy", "FEDFUNDS"), ("unrate", "UNRATE")):
        rows = (fred or {}).get(sid) or []
        if rows:
            v[key], asof[key] = rows[-1][1], rows[-1][0]
    t3m = fred_rows.get("T10Y3M") or []
    if t3m:
        v["curve"], asof["curve"] = t3m[-1][1], t3m[-1][0]
    return v, asof


def outcome(T: dict, m: str) -> dict:
    p0 = T[m]["sp"]
    out = {}
    for h in (1, 3, 12, 36):
        x = T.get(madd(m, h))
        out[f"r{h}"] = _r((x["sp"] / p0 - 1) * 100) if x else None
    nxt = [T[madd(m, j)]["sp"] for j in range(1, 37) if madd(m, j) in T]
    if len(nxt) == 36:
        out["worst36"] = _r((min(nxt) / p0 - 1) * 100)
        out["best36"] = _r((max(nxt) / p0 - 1) * 100)
    return out


def path(T: dict, m: str, base: float | None = None) -> list:
    p0 = base or T[m]["sp"]
    return [_r(T[madd(m, j)]["sp"] / p0 * 100, 1) if madd(m, j) in T else None for j in range(-WIN, WIN + 1)]


def events_near(m: str, before: int, after: int) -> list[dict]:
    lo, hi = madd(m, -before), madd(m, after)
    out = []
    for em, text in config.LONG_EVENTS:
        if lo <= em <= hi:
            y0, m0, y1, m1 = int(m[:4]), int(m[5:7]), int(em[:4]), int(em[5:7])
            out.append({"month": em, "label": mlabel(em), "text": text, "offset": (y1 - y0) * 12 + (m1 - m0)})
    return out


def eqgdp_peaks(fred_rows: dict, spx: list) -> dict | None:
    """Peaks in stocks as a share of GDP, found with hindsight: a quarter that is the highest of the two years either
    side of it, after which the ratio fell 20% or more within three years. For each, the S&P 500's deepest close
    in the three years after that quarter ended."""
    g = {d: v for d, v in fred_rows.get("GDP") or []}
    rows = [[d, v / (g[d] * 1000) * 100] for d, v in fred_rows.get("NCBEILQ027S") or [] if g.get(d)]
    if len(rows) < 40 or not spx:
        return None
    days = [d for d, _ in spx]
    import bisect

    def close_on(day: str):
        i = bisect.bisect_right(days, day) - 1
        return (spx[i][0], spx[i][1]) if i >= 0 else None

    def q_end(d: str) -> str:
        y, mo = int(d[:4]), int(d[5:7]) + 2
        last = (dt.date(y + (mo // 12), mo % 12 + 1, 1) - dt.timedelta(days=1))
        return last.isoformat()

    def qlab(d: str) -> str:
        return f"Q{(int(d[5:7]) - 1) // 3 + 1} {d[:4]}"
    peaks = []
    for i in range(8, len(rows) - 8):
        v = rows[i][1]
        if v < max(r[1] for r in rows[i - 8:i + 9]):
            continue
        after = rows[i + 1:i + 13]
        low = min(after, key=lambda r: r[1])
        if low[1] > v * 0.8:
            continue
        end = q_end(rows[i][0])
        c0 = close_on(end)
        if not c0:
            continue
        stop = (dt.date.fromisoformat(end) + dt.timedelta(days=3 * 365)).isoformat()
        seg = [(d, c) for d, c in spx if end < d <= stop]
        if not seg:
            continue
        lo_d, lo_c = min(seg, key=lambda x: x[1])
        months = (int(lo_d[:4]) - int(end[:4])) * 12 + int(lo_d[5:7]) - int(end[5:7])
        peaks.append({"quarter": rows[i][0], "label": qlab(rows[i][0]), "ratio": round(v), "low_ratio": round(low[1]),
                      "low_ratio_label": qlab(low[0]), "ratio_drop": round((low[1] / v - 1) * 100),
                      "spx_from": c0[0], "spx_low_day": lo_d, "spx_drop": round((lo_c / c0[1] - 1) * 100, 1), "months_to_low": months})
    last = rows[-1]
    return {"peaks": peaks, "now": round(last[1]), "now_label": qlab(last[0]), "record": round(max(r[1] for r in rows)),
            "is_record": last[1] >= max(r[1] for r in rows),
            # the usual median: with an even count, the average of the two middle drops (not the milder of them)
            "median_drop": round(quantile([p["spx_drop"] for p in peaks], 0.5), 1) if peaks else None}


def compute(history: dict | None, spx_recent: dict | None, fred_rows: dict, today: dt.date, built: str) -> dict | None:
    if not history or not history.get("shiller"):
        return None
    T = table(history["shiller"], history.get("fred") or {})
    if len(T) < 1500:
        return None
    rows = {d: c for d, c in history.get("spx") or []}
    for d, c in (spx_recent or {}).get("_series") or []:
        rows[d] = c
    spx = sorted([d, c] for d, c in rows.items() if d <= today.isoformat())
    now, asof = now_values(T, spx, fred_rows or {}, history.get("fred") or {}, today)
    keys = [k for k, *_ in MEASURES]
    if any(now.get(k) is None for k in keys):
        return None
    cur = today.isoformat()[:7]
    last_ok = madd(cur, -RECENT)
    pool = [(m, T[m]) for m in sorted(T) if m <= last_ok and all(T[m].get(k) is not None for k in keys)]
    if len(pool) < 600:
        return None
    mean = {k: sum(v[k] for _, v in pool) / len(pool) for k in keys}
    sd = {k: math.sqrt(sum((v[k] - mean[k]) ** 2 for _, v in pool) / (len(pool) - 1)) or 1.0 for k in keys}

    def dist(v):
        return math.sqrt(sum(((v[k] - now[k]) / sd[k]) ** 2 for k in keys))

    def mdiff(a, b):
        return abs((int(a[:4]) - int(b[:4])) * 12 + int(a[5:7]) - int(b[5:7]))

    ranked = sorted((dist(v), m) for m, v in pool)
    picked: list[tuple] = []
    for d, m in ranked:
        if all(mdiff(m, p) >= SEP for _, p in picked):
            picked.append((d, m))
            if len(picked) == K:
                break

    def pct(k):
        vals = [v[k] for _, v in pool]
        return round(100 * sum(1 for x in vals if x < now[k]) / len(vals))

    def entry(m, d, title=None):
        v = T[m]
        return {"month": m, "label": mlabel(m), "title": title, "distance": _r(d, 2),
                "values": {k: _r(v.get(k), 2) for k, *_ in MEASURES + EXTRAS}, "out": outcome(T, m),
                "path": path(T, m), "events": events_near(m, 24, 24)}

    matches = [entry(m, d) for d, m in picked]
    peaks = [entry(m, dist(T[m]) if all(T[m].get(k) is not None for k in keys) else None, title) for m, title in PEAKS if m in T]
    today_path = [_r(T[madd(cur, j)]["sp"] / now["sp"] * 100, 1) if madd(cur, j) in T else None for j in range(-WIN, 0)] + [100.0]
    return {
        "built": built, "month": cur, "label": mlabel(cur),
        "now": {k: _r(now.get(k), 2) for k, *_ in MEASURES + EXTRAS}, "asof": asof,
        "pct": {k: pct(k) for k in keys},
        "measures": [{"key": k, "label": lab, "unit": u, "dp": dp} for k, lab, u, dp in MEASURES],
        "extras": [{"key": k, "label": lab, "unit": u, "dp": dp} for k, lab, u, dp in EXTRAS],
        "pool": {"from": pool[0][0], "to": pool[-1][0], "months": len(pool)},
        "k": len(matches), "sep_months": SEP, "recent_months": RECENT, "win": WIN,
        "matches": matches, "peaks": peaks, "today_path": today_path,
        "today_events": events_near(cur, 24, 0),
        "first_month": min(T),
        "eqgdp": eqgdp_peaks(fred_rows or {}, spx),
    }
