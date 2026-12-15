"""Credit spreads over a century, and what followed similar spreads in the past. Counts from history, not forecasts.

Two monthly spreads from FRED:
  * Moody's seasoned Baa corporate bond yield minus the 10-year Treasury yield (BAA, GS10), from April 1953;
  * Baa minus Aaa corporate bond yields (BAA, AAA), from January 1919.
For the latest month's spread, every earlier month whose spread sat within a narrow band of it is found, and what the
spread did 3 and 12 months later is counted: how often it was wider or narrower, the middle change and the range.
Neighboring months overlap, so the number of separate episodes is reported beside the number of months."""
from __future__ import annotations

import statistics

HORIZONS = (3, 12)
FLAT = 0.05  # a change smaller than this (in percentage points) counts as "about the same"
SERIES = {
    # key: (name, minuend, subtrahend, band in percentage points)
    "baa10": ("Baa corporate bonds minus the 10-year Treasury", "BAA", "GS10", 0.15),
    "baa_aaa": ("Baa minus Aaa corporate bonds", "BAA", "AAA", 0.10),
}


def monthly(rows) -> dict[str, float]:
    """[[date, value], ...] -> {"YYYY-MM": value}"""
    return {str(d)[:7]: float(v) for d, v in rows or [] if v is not None}


def madd(m: str, k: int) -> str:
    n = int(m[:4]) * 12 + int(m[5:7]) - 1 + k
    return f"{n // 12:04d}-{n % 12 + 1:02d}"


def _q(xs: list[float], q: float) -> float | None:
    s = sorted(xs)
    if not s:
        return None
    i = (len(s) - 1) * q
    lo = int(i)
    hi = min(lo + 1, len(s) - 1)
    return s[lo] + (s[hi] - s[lo]) * (i - lo)


def _r(v, dp=2):
    return None if v is None else round(v, dp)


def episodes(months: list[str]) -> int:
    """Separate runs of consecutive months."""
    n, prev = 0, None
    for m in sorted(months):
        if prev is None or madd(prev, 1) != m:
            n += 1
        prev = m
    return n


def spread(fred: dict, a: str, b: str) -> dict[str, float]:
    A, B = monthly(fred.get(a)), monthly(fred.get(b))
    return {m: A[m] - B[m] for m in sorted(set(A) & set(B))}


def follow(S: dict[str, float], band: float, horizons=HORIZONS) -> dict:
    """Where the latest spread sits in its history, and what followed the months that were close to it."""
    months = sorted(S)
    last = months[-1]
    now = S[last]
    vals = [S[m] for m in months]
    below = sum(v < now for v in vals)
    equal = sum(v == now for v in vals)
    hi_m = max(months, key=lambda m: S[m])
    lo_m = min(months, key=lambda m: S[m])
    y1 = S.get(madd(last, -12))
    out = {"now": _r(now), "month": last, "first": months[0], "band": band, "months_n": len(months),
           "pct": round((below + 0.5 * equal) / len(vals) * 100, 1), "median": _r(statistics.median(vals)),
           "high": [hi_m, _r(S[hi_m])], "low": [lo_m, _r(S[lo_m])],
           "chg_1y": _r(now - y1) if y1 is not None else None, "after": []}
    for h in horizons:
        ch = []
        for m in months:
            e = madd(m, h)
            if e in S and abs(S[m] - now) <= band:  # the whole h months after it are already history
                ch.append((m, S[e] - S[m]))
        if not ch:
            out["after"].append({"months": h, "n": 0})
            continue
        d = [c for _, c in ch]
        wid = max(ch, key=lambda x: x[1])
        nar = min(ch, key=lambda x: x[1])
        out["after"].append({
            "months": h, "n": len(ch), "episodes": episodes([m for m, _ in ch]),
            "wider": sum(c > FLAT for c in d), "narrower": sum(c < -FLAT for c in d),
            "median": _r(statistics.median(d)), "p10": _r(_q(d, 0.1)), "p90": _r(_q(d, 0.9)),
            "widest": [wid[0], _r(wid[1])], "narrowest": [nar[0], _r(nar[1])],
        })
    return out


def outlook(fred: dict) -> dict:
    """Both spreads, each with its history counts. Empty when the history did not load."""
    out = {}
    for key, (name, a, b, band) in SERIES.items():
        S = spread(fred or {}, a, b)
        if len(S) < 120:
            continue
        out[key] = {"name": name, "ids": [a, b], **follow(S, band)}
    return out


def chart_rows(fred: dict, key: str) -> list[list]:
    """The whole monthly spread for charts: [["YYYY-MM-01", points], ...]"""
    _, a, b, _ = SERIES[key]
    return [[m + "-01", round(v, 2)] for m, v in spread(fred or {}, a, b).items()]
