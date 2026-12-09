"""History's odds: what the S&P 500 did next when conditions looked like today.

No AI and no fitted model. Fixed rules, published on the app's Odds page:

1. Describe the market at every month-end since 1955 with seven measures (MEASURES).
2. Put each measure in standard units (distance from its 1955-to-a-year-ago average, in standard deviations)
   and pick the 30 month-ends closest to today by straight-line distance, every measure weighted equally.
   Picks must be at least 3 months apart, so one episode cannot fill the list.
3. Count what happened next over 1, 3, 6 and 12 months: higher or lower at the end, the deepest dip and the
   best rally along the way, new record highs, and drops into a bear market (20% below the record high).
4. Month radar: a month's odds of rising are an even blend of its record since 1928 and what that calendar
   month did in the 12 months after each of the 30 matches.

Every number is a count of past cases, shown with how many cases it rests on.
"""
from __future__ import annotations

import bisect
import datetime as dt
import math

MEASURES = [  # key, label, unit, decimals
    ("dd", "Below the record high", "%", 1),
    ("trend", "Versus its 200-day average", "%", 1),
    ("mom12", "Change over 12 months", "%", 1),
    ("vol", "Volatility, last 3 months (annualized)", "%", 1),
    ("fed6", "Fed funds rate, change over 6 months", "pt", 2),
    ("curve", "10-year minus 3-month Treasury yield", "pt", 2),
    ("credit", "Moody's Baa minus Aaa bond yield", "pt", 2),
]
K = 30            # matches kept
SEP = 3           # minimum months between two matches
HORIZONS = (1, 3, 6, 12)
POOL_START = "1955-01"
MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]


# ---------------------------------------------------------------- small helpers

def madd(m: str, k: int) -> str:
    """'2026-12' plus k months."""
    y, mo = int(m[:4]), int(m[5:7]) - 1 + k
    y += mo // 12
    return f"{y:04d}-{mo % 12 + 1:02d}"


def mlabel(m: str) -> str:
    return f"{MON[int(m[5:7]) - 1]} {m[:4]}"


def quantile(xs, q: float):
    s = sorted(x for x in xs if x is not None)
    if not s:
        return None
    p = (len(s) - 1) * q
    f = math.floor(p)
    c = min(f + 1, len(s) - 1)
    return s[f] + (s[c] - s[f]) * (p - f)


def wilson(k: int, n: int, z: float = 1.645) -> tuple[float | None, float | None]:
    """90% range for a share of k out of n (Wilson score interval)."""
    if not n:
        return None, None
    p = k / n
    den = 1 + z * z / n
    mid = (p + z * z / (2 * n)) / den
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den
    return max(0.0, mid - half), min(1.0, mid + half)


def _r(v, dp=1):
    return None if v is None else round(v, dp)


def _share(k: int, n: int):
    return None if not n else round(100 * k / n, 1)


# ---------------------------------------------------------------- daily price history

class Daily:
    """Daily closes with running record highs, month-ends and fast window sums."""

    def __init__(self, rows: list[list]):
        self.d = [r[0] for r in rows]
        self.c = [float(r[1]) for r in rows]
        n = len(self.c)
        self.hi, top = [], -math.inf
        for x in self.c:
            top = max(top, x)
            self.hi.append(top)
        self.under = [c / h for c, h in zip(self.c, self.hi)]  # 1.0 at a record, 0.8 = 20% below it
        self.ps = [0.0]
        for x in self.c:
            self.ps.append(self.ps[-1] + x)
        self.s1, self.s2 = [0.0] * n, [0.0] * n
        for i in range(1, n):
            lr = math.log(self.c[i] / self.c[i - 1])
            self.s1[i] = self.s1[i - 1] + lr
            self.s2[i] = self.s2[i - 1] + lr * lr
        self.months, self.me = [], []
        for i, d in enumerate(self.d):
            if self.months and self.months[-1] == d[:7]:
                self.me[-1] = i
            else:
                self.months.append(d[:7])
                self.me.append(i)
        self.mpos = {m: k for k, m in enumerate(self.months)}

    def at_or_before(self, day: str) -> int:
        return bisect.bisect_right(self.d, day) - 1

    def avg200(self, i: int):
        return (self.ps[i + 1] - self.ps[i - 199]) / 200 if i >= 199 else None

    def vol(self, i: int, w: int = 63):
        if i < w:
            return None
        a, b = self.s1[i] - self.s1[i - w], self.s2[i] - self.s2[i - w]
        return math.sqrt(max((b - a * a / w) / (w - 1), 0.0) * 252) * 100

    def market(self, i: int, base_i: int | None) -> dict:
        a = self.avg200(i)
        return {"dd": (self.c[i] / self.hi[i] - 1) * 100,
                "trend": (self.c[i] / a - 1) * 100 if a else None,
                "mom12": (self.c[i] / self.c[base_i] - 1) * 100 if base_i is not None and base_i >= 0 else None,
                "vol": self.vol(i)}

    def outcome(self, k: int, h: int) -> dict:
        """What followed month-end k over the next h month-ends."""
        i, j = self.me[k], self.me[k + h]
        c0, seg = self.c[i], self.c[i + 1:j + 1]
        return {"ret": (self.c[j] / c0 - 1) * 100, "lo": (min(seg) / c0 - 1) * 100, "up": (max(seg) / c0 - 1) * 100,
                "high": max(seg) > self.hi[i], "bear": min(self.under[i + 1:j + 1]) <= 0.8,
                "dd0": (c0 / self.hi[i] - 1) * 100}

    def month_move(self, k: int, from_day: int | None = None) -> tuple[float, float] | None:
        """Change over month k and its deepest dip along the way: from the prior month-end, or with from_day,
        from the close on or before that day of the month (the rest of the month)."""
        i1 = self.me[k]
        i0 = self.me[k - 1] if from_day is None else self.at_or_before(f"{self.months[k]}-{from_day:02d}")
        if i0 < 0 or i1 <= i0:
            return None
        c0 = self.c[i0]
        return (self.c[i1] / c0 - 1) * 100, (min(self.c[i0 + 1:i1 + 1]) / c0 - 1) * 100


# ---------------------------------------------------------------- macro measures

def monthly(rows: list[list]) -> dict:
    return {r[0][:7]: r[1] for r in rows or []}


def macro_at(F: dict, m: str) -> dict:
    ff, g10, b3, baa, aaa = (F.get(x, {}) for x in ("FEDFUNDS", "GS10", "TB3MS", "BAA", "AAA"))
    m6 = madd(m, -6)
    return {"fed6": ff[m] - ff[m6] if m in ff and m6 in ff else None,
            "curve": g10[m] - b3[m] if m in g10 and m in b3 else None,
            "credit": baa[m] - aaa[m] if m in baa and m in aaa else None}


def macro_now(F: dict, fred_rows: dict, today: dt.date) -> tuple[dict, dict]:
    """Today's macro measures from the freshest series, with the date each one is as of."""
    out, asof = {}, {}
    tgt = fred_rows.get("DFEDTARU") or []
    if tgt:
        then = (today - dt.timedelta(days=182)).isoformat()
        prior = [r for r in tgt if r[0] <= then]
        if prior:
            out["fed6"], asof["fed6"] = tgt[-1][1] - prior[-1][1], tgt[-1][0]
    sp = fred_rows.get("T10Y3M") or []
    if sp:
        out["curve"], asof["curve"] = sp[-1][1], sp[-1][0]
    last = sorted(set(F.get("BAA", {})) & set(F.get("AAA", {})))
    if last:
        m = last[-1]
        out["credit"], asof["credit"] = F["BAA"][m] - F["AAA"][m], m + "-01"
    ff = F.get("FEDFUNDS", {})
    if "fed6" not in out and ff:
        m = max(ff)
        if madd(m, -6) in ff:
            out["fed6"], asof["fed6"] = ff[m] - ff[madd(m, -6)], m + "-01"
    if "curve" not in out:
        both = sorted(set(F.get("GS10", {})) & set(F.get("TB3MS", {})))
        if both:
            out["curve"], asof["curve"] = F["GS10"][both[-1]] - F["TB3MS"][both[-1]], both[-1] + "-01"
    return out, asof


# ---------------------------------------------------------------- summaries

def summarize(outs: list[dict]) -> dict | None:
    n = len(outs)
    if not n:
        return None
    up = sum(1 for o in outs if o["ret"] > 0)
    down = sum(1 for o in outs if o["ret"] < 0)
    lo, hi = wilson(up, n)
    bear_base = [o for o in outs if o["dd0"] > -20]
    return {
        "n": n, "n_up": up, "n_down": down, "p_up": _share(up, n), "p_down": _share(down, n),
        "p_up_lo": _r(lo * 100), "p_up_hi": _r(hi * 100),
        "median": _r(quantile([o["ret"] for o in outs], 0.5)),
        "q25": _r(quantile([o["ret"] for o in outs], 0.25)), "q75": _r(quantile([o["ret"] for o in outs], 0.75)),
        "p_drop5": _share(sum(1 for o in outs if o["lo"] <= -5), n),
        "p_drop10": _share(sum(1 for o in outs if o["lo"] <= -10), n),
        "dip_median": _r(quantile([o["lo"] for o in outs], 0.5)),
        "dip_q10": _r(quantile([o["lo"] for o in outs], 0.1)),
        "p_rally5": _share(sum(1 for o in outs if o["up"] >= 5), n),
        "p_rally10": _share(sum(1 for o in outs if o["up"] >= 10), n),
        "rally_median": _r(quantile([o["up"] for o in outs], 0.5)),
        "p_high": _share(sum(1 for o in outs if o["high"]), n),
        "p_bear": _share(sum(1 for o in bear_base if o["bear"]), len(bear_base)), "n_bear": len(bear_base),
    }


def calendar_stats(moves: list[tuple]) -> dict | None:
    """moves: (change %, deepest dip %) for one calendar month across years."""
    n = len(moves)
    if not n:
        return None
    up = sum(1 for r, _ in moves if r > 0)
    down = sum(1 for r, _ in moves if r < 0)
    return {"n": n, "up": up, "down": down, "p_up": _share(up, n), "p_down": _share(down, n), "avg": _r(sum(r for r, _ in moves) / n),
            "median": _r(quantile([r for r, _ in moves], 0.5)),
            "p_dip5": _share(sum(1 for _, dip in moves if dip <= -5), n)}


def lean(p: float | None) -> str:
    if p is None:
        return "even"
    return "up" if p >= 55 else "down" if p <= 45 else "even"


# ---------------------------------------------------------------- main

def compute(history: dict | None, spx_recent: dict | None, fred_rows: dict, today: dt.date, built: str,
            ixic_recent: dict | None = None) -> dict | None:
    """history: sources.load_history(); spx_recent: the S&P 500 entry from market_stats (has today's price)."""
    if not history or not history.get("spx"):
        return None
    rows = {d: c for d, c in history["spx"]}
    for d, c in (spx_recent or {}).get("_series") or []:  # the last 3 years, including today's live price
        rows[d] = c
    D = Daily(sorted([d, c] for d, c in rows.items() if d <= today.isoformat()))
    if len(D.c) < 5000:
        return None
    F = {k: monthly(v) for k, v in (history.get("fred") or {}).items()}

    cur_month = today.isoformat()[:7]
    complete = [k for k, m in enumerate(D.months) if m < cur_month]
    if not complete:
        return None
    last_k = complete[-1]                      # last finished month
    n_now = len(D.c) - 1

    # ---- every month-end described by the seven measures
    def feats_at(k: int) -> dict:
        i = D.me[k]
        f = D.market(i, D.me[k - 12] if k >= 12 else None)
        f.update(macro_at(F, D.months[k]))
        return f

    keys = [m[0] for m in MEASURES]
    pool = []
    start_k = D.mpos.get(POOL_START, 0)
    for k in range(max(start_k, 12), last_k - 12 + 1):
        f = feats_at(k)
        if all(f.get(x) is not None for x in keys):
            pool.append((k, f))
    if len(pool) < 120:
        return None
    mean = {x: sum(f[x] for _, f in pool) / len(pool) for x in keys}
    sd = {x: math.sqrt(sum((f[x] - mean[x]) ** 2 for _, f in pool) / (len(pool) - 1)) or 1.0 for x in keys}

    # ---- today
    base_i = D.at_or_before((today - dt.timedelta(days=365)).isoformat())
    now = D.market(n_now, base_i)
    mac, mac_asof = macro_now(F, fred_rows, today)
    now.update(mac)
    if any(now.get(x) is None for x in keys):
        return None

    def dist(f: dict) -> float:
        return math.sqrt(sum(((f[x] - now[x]) / sd[x]) ** 2 for x in keys))

    ranked = sorted((dist(f), k, f) for k, f in pool)
    picked: list[tuple] = []
    for dd, k, f in ranked:
        if all(abs(k - p[1]) >= SEP for p in picked):
            picked.append((dd, k, f))
            if len(picked) == K:
                break

    # ---- what happened next, for the matches and for every month since 1928
    windows = []
    for h in HORIZONS:
        match = summarize([D.outcome(k, h) for _, k, _ in picked])
        every = summarize([D.outcome(k, h) for k in range(0, last_k - h + 1)])
        windows.append({"months": h, "match": match, "all": every})

    # ---- paths of the matches over the next 12 months
    paths = [[0.0] + [round((D.c[D.me[k + j]] / D.c[D.me[k]] - 1) * 100, 2) for j in range(1, 13)] for _, k, _ in picked]
    fan = {"cats": ["Now"] + [f"+{j} mo" for j in range(1, 13)],
           "p10": [], "p25": [], "p50": [], "p75": [], "p90": [], "paths": paths}
    for j in range(13):
        col = [p[j] for p in paths]
        for key, q in (("p10", .1), ("p25", .25), ("p50", .5), ("p75", .75), ("p90", .9)):
            fan[key].append(_r(quantile(col, q), 2))

    # ---- month radar: calendar-month record since 1928, and the same month after each match.
    # The current month counts only what is left of it: from the same day of the month to its last close.
    this_mo, rest_day = int(cur_month[5:7]), today.day
    hist_moves: dict[int, list] = {mo: [] for mo in range(1, 13)}
    for k in range(1, last_k + 1):
        mo = int(D.months[k][5:7])
        mv = D.month_move(k, rest_day if mo == this_mo else None)
        if mv:
            hist_moves[mo].append(mv)
    match_moves: dict[int, list] = {mo: [] for mo in range(1, 13)}
    for _, k, _ in picked:
        for j in range(1, 13):
            mo = int(D.months[k + j][5:7])
            mv = D.month_move(k + j, rest_day if mo == this_mo else None)
            if mv:
                match_moves[mo].append(mv)
    radar = []
    for j in range(12):
        m = madd(cur_month, j)
        mo = int(m[5:7])
        hs, ms = calendar_stats(hist_moves[mo]), calendar_stats(match_moves[mo])
        p = None if not hs or not ms else round((hs["p_up"] + ms["p_up"]) / 2, 1)
        pd = None if not hs or not ms else round((hs["p_down"] + ms["p_down"]) / 2, 1)
        dip = None if not hs or not ms else round((hs["p_dip5"] + ms["p_dip5"]) / 2, 1)
        cell = {"month": m, "label": mlabel(m), "short": MON[mo - 1], "hist": hs, "match": ms, "p_up": p, "p_down": pd,
                "p_dip5": dip, "lean": lean(p)}
        if j == 0:
            cell["rest_from"] = today.isoformat()
            cell["mtd"] = _r((D.c[n_now] / D.c[D.me[last_k]] - 1) * 100)
            cell["mtd_from"] = D.d[D.me[last_k]]
        radar.append(cell)

    # ---- today's measures, with where each sits among all month-ends since 1955
    def pct_rank(x: str) -> float:
        vals = [f[x] for _, f in pool]
        return round(100 * (sum(1 for v in vals if v < now[x]) + 0.5 * sum(1 for v in vals if v == now[x])) / len(vals))

    now_rows = [{"key": x, "label": lab, "unit": unit, "dp": dp, "value": _r(now[x], dp), "pct": pct_rank(x),
                 "asof": mac_asof.get(x, D.d[n_now])} for x, lab, unit, dp in MEASURES]

    matches = []
    for dd, k, f in picked:
        o12 = D.outcome(k, 12)
        matches.append({"month": D.months[k], "label": mlabel(D.months[k]), "distance": round(dd, 2),
                        "measures": {x: _r(f[x], 2) for x in keys},
                        "r1": _r(D.outcome(k, 1)["ret"]), "r3": _r(D.outcome(k, 3)["ret"]), "r6": _r(D.outcome(k, 6)["ret"]),
                        "r12": _r(o12["ret"]), "dip12": _r(o12["lo"]), "rally12": _r(o12["up"]),
                        "high12": o12["high"], "bear12": o12["bear"]})

    # ---- both sides of the coin: the same facts, counted for the matches that went each way
    def side(sign: int) -> dict:
        went = [x for x in matches if x["r12"] is not None and (x["r12"] < 0 if sign < 0 else x["r12"] > 0)]
        ext = min if sign < 0 else max
        pick = ext(matches, key=lambda x: x["r12"]) if matches else None
        return {"n": len(went), "of": len(matches),
                "median12": _r(quantile([x["r12"] for x in went], 0.5)),
                "dip_median": _r(quantile([x["dip12"] for x in went], 0.5)),
                "rally_median": _r(quantile([x["rally12"] for x in went], 0.5)),
                "months": [x["label"] for x in sorted(went, key=lambda x: x["month"])],
                "extreme": {"label": pick["label"], "r12": pick["r12"]} if pick else None}
    sides = {"bear": side(-1), "bull": side(1)}

    # ---- narratives: the market's stories as fixed rules, tested on every month since 1928
    from . import narratives as NV
    nas = {d: c for d, c in history.get("ixic") or []}
    for d, c in (ixic_recent or {}).get("_series") or []:
        nas[d] = c
    X = NV.Data(history.get("fred") or {}, history.get("shiller") or [], fred_rows,
                sorted([d, c] for d, c in nas.items() if d <= today.isoformat()))
    every_by_h = {w["months"]: w["all"] for w in windows}
    mk_now = {"dd": now["dd"], "mom12": now["mom12"], "day": D.d[n_now]}
    stories = NV.compute(D, X, lambda k: D.market(D.me[k], D.me[k - 12] if k >= 12 else None), last_k, every_by_h,
                         NV.now_readings(X, mk_now, today))
    all36 = NV.summarize([D.outcome(k, 36) for k in range(0, last_k - 36 + 1)])
    for sgn, key in ((-1, "bear"), (1, "bull")):
        lean_key = "against" if sgn < 0 else "for"
        sides[key]["narratives"] = [{"key": x["key"], "h": [int(hh) for hh, ln in (x.get("leans") or {}).items() if ln == lean_key]}
                                    for x in stories if (x.get("now") or {}).get("on")
                                    and any(ln == lean_key for ln in (x.get("leans") or {}).values())]

    return {
        "built": built, "index": "S&P 500", "first_day": D.d[0], "last_day": D.d[n_now],
        "price": _r(D.c[n_now], 2), "record": _r(D.hi[n_now], 2), "record_day": D.d[D.c.index(D.hi[n_now])],
        "pool": {"from": D.months[pool[0][0]], "to": D.months[pool[-1][0]], "months": len(pool)},
        "k": len(picked), "sep_months": SEP, "now": now_rows, "windows": windows, "fan": fan, "radar": radar,
        "matches": matches, "years_of_months": len(hist_moves[1]), "sides": sides, "narratives": stories,
        "all36": {x: all36[x] for x in ("n", "p_up", "p_down", "median", "p_drop10", "p_bear")} if all36 else None,
        "lean_pts": NV.LEAN_PTS,
    }
