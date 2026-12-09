"""Narratives: the stories the market is telling itself, each turned into a fixed rule and tested against history.

For every month-end since 1928 where the data exist, each rule is either true or false. For the months where it was
true, we count what the S&P 500 did next, exactly as the Odds page does for its matches, and compare that with all
months. History decides which side of the coin each narrative lands on: the rules are written the same way whether
the story is bullish or bearish, and no rule is tuned to today's numbers. No AI, no fitted model.
"""
from __future__ import annotations

import datetime as dt
import re

from .odds import MON, madd, mlabel, summarize

LEAN_PTS = 5.0   # a narrative "leans" when its 12-month odds of a higher market differ from all months by this much
FEW_EPISODES = 5


# ---------------------------------------------------------------- monthly series helpers

def by_month(rows) -> dict:
    return {r[0][:7]: float(r[1]) for r in rows or [] if r[1] is not None}


def month_avg(rows) -> dict:
    """Weekly or daily rows to monthly averages."""
    acc: dict[str, list] = {}
    for d, v in rows or []:
        if v is not None:
            acc.setdefault(d[:7], []).append(float(v))
    return {m: sum(v) / len(v) for m, v in acc.items()}


def latest(s: dict, before: str | None = None) -> str | None:
    ks = [m for m in s if before is None or m < before]
    return max(ks) if ks else None


class Data:
    """Every monthly series the rules use, keyed 'YYYY-MM'."""

    def __init__(self, fred: dict, shiller: list, fred_rows: dict, ixic: list | None = None):
        F = {k: by_month(v) for k, v in (fred or {}).items()}
        ff, disc = F.get("FEDFUNDS", {}), F.get("M13009USM156NNBR", {})
        # the policy rate: the fed funds rate from July 1954, the New York Fed's discount rate before that
        self.policy = {m: v for m, v in disc.items() if m < "1954-07"} | {m: v for m, v in ff.items() if m >= "1954-07"}
        self.payems, self.unrate, self.cpi = F.get("PAYEMS", {}), F.get("UNRATE", {}), F.get("CPIAUCNS", {})
        self.wti = F.get("WTISPLC", {})
        self.claims = month_avg((fred or {}).get("ICSA"))
        baa, aaa = F.get("BAA", {}), F.get("AAA", {})
        self.credit = {m: baa[m] - aaa[m] for m in baa if m in aaa}
        self.ltr, self.cape, self.earn = {}, {}, {}
        for r in shiller or []:
            d, lr, pe, e = r[:4]
            m = d[:7]
            if lr is not None:
                self.ltr[m] = lr
            if pe is not None:
                self.cape[m] = pe
            if e is not None:
                self.earn[m] = e
        for m, v in F.get("GS10", {}).items():  # the same series after 1953; FRED is updated first
            self.ltr[m] = v
        tb3 = F.get("TB3MS", {})
        self.curve = {m: self.ltr[m] - tb3[m] for m in tb3 if m in self.ltr}   # long rate minus 3-month bill, from 1934
        # Nasdaq Composite: percent below its record at each month-end, and at the latest close
        self.ixic_dd, self.ixic_now, top = {}, None, 0.0
        for d, c in ixic or []:
            top = max(top, c)
            self.ixic_dd[d[:7]] = (c / top - 1) * 100
            self.ixic_now = (d, (c / top - 1) * 100)
        self.fred_rows = fred_rows or {}
        # stocks as a share of GDP: market value of nonfinancial corporate equities over GDP, quarterly from 1951
        g = {d: v for d, v in self.fred_rows.get("GDP") or []}
        self.eqgdp = {d[:7]: v / (g[d] * 1000) * 100 for d, v in self.fred_rows.get("NCBEILQ027S") or [] if g.get(d)}

    def eqgdp_known(self, m: str):
        """The latest quarter published by month-end m (the Fed's Z.1 comes out about 10 weeks after a quarter
        ends), with its value and the highest value up to then."""
        qs = [q for q in self.eqgdp if madd(q, 5) <= m]
        if not qs:
            return None
        q = max(qs)
        return q, self.eqgdp[q], max(v for k, v in self.eqgdp.items() if k <= q)

    # rule helpers: None when the data are missing, so the month is left out
    @staticmethod
    def chg(s: dict, m: str, k: int):
        a, b = s.get(m), s.get(madd(m, -k))
        return None if a is None or b is None else a - b

    @staticmethod
    def yoy(s: dict, m: str):
        a, b = s.get(m), s.get(madd(m, -12))
        return None if a is None or b is None or b <= 0 else (a / b - 1) * 100

    @staticmethod
    def window(s: dict, m: str, k0: int, k1: int) -> list:
        """Values from k0 to k1 months before m (k0 > k1 >= 1)."""
        return [s[x] for x in (madd(m, -j) for j in range(k1, k0 + 1)) if x in s]

    def sahm(self, m: str):
        """3-month average unemployment rate minus its lowest 3-month average of the prior 12 months."""
        def avg3(x):  # a month the government did not publish (Oct 2025) is skipped
            v = [u for u in (self.unrate.get(madd(x, -j)) for j in range(3)) if u is not None]
            return sum(v) / len(v) if len(v) >= 2 else None
        now = avg3(m)
        prior = [a for a in (avg3(madd(m, -j)) for j in range(1, 13)) if a is not None]
        if now is None or len(prior) < 10:
            return None
        return now - min(prior)


# ---------------------------------------------------------------- the narratives
# Each rule gets the month-end being tested (m) and the market at that month-end (mk: dd = % below the record,
# mom12 = % change over 12 months). Data released after a month ends (jobs, prices, earnings) are read from the
# month before, the way they were known at the time. Figures are today's revised data.

def _fed(X, m, mk):
    c = X.chg(X.policy, m, 6)
    return None if c is None else c >= 0.25


def _payrolls(X, m, mk):
    c = X.chg(X.payems, madd(m, -1), 1)
    return None if c is None else c < 0


def _sahm(X, m, mk):
    s = X.sahm(madd(m, -1))
    return None if s is None else s >= 0.5


def _cpi(X, m, mk):
    y = X.yoy(X.cpi, madd(m, -1))
    return None if y is None else y >= 3.0


def _oil(X, m, mk):
    y = X.yoy(X.wti, m)
    return None if y is None else y >= 50


def _credit(X, m, mk):
    c = X.chg(X.credit, m, 6)
    return None if c is None else c >= 0.25


def _cape(X, m, mk):
    v = X.cape.get(m)
    return None if v is None else v >= 30


def _ylong(X, m, mk):
    v, prior = X.ltr.get(m), X.window(X.ltr, m, 180, 1)
    if v is None or len(prior) < 170:
        return None
    return v >= max(prior) - 0.25


def _near(X, m, mk):
    return None if mk.get("dd") is None else mk["dd"] > -10


def _mom(X, m, mk):
    return None if mk.get("mom12") is None else mk["mom12"] >= 10


def _claims(X, m, mk):
    v, prior = X.claims.get(madd(m, -1)), X.window(X.claims, m, 25, 2)
    if v is None or len(prior) < 22:
        return None
    return v <= min(prior)


def _earn(X, m, mk):
    y = X.yoy(X.earn, madd(m, -3))
    return None if y is None else y >= 10


def _eqgdp(X, m, mk):
    k = X.eqgdp_known(m)
    return None if k is None else k[1] >= 0.95 * k[2]


def _tech(X, m, mk):
    n = X.ixic_dd.get(m)
    return None if n is None or mk.get("dd") is None else (mk["dd"] > -10 and n <= -10)


def _inverted(X, m, mk):
    seen = [X.curve.get(madd(m, -j)) for j in range(24)]
    if sum(1 for v in seen if v is not None) < 20:
        return None
    return any(v is not None and v < 0 for v in seen)


def _both(f, g):
    def rule(X, m, mk):
        a, b = f(X, m, mk), g(X, m, mk)
        return None if a is None or b is None else a and b
    return rule


NARRATIVES = [
    # key, title, rule as published, test
    ("fed_hiking", "The Fed is raising rates",
     "The policy rate is at least 0.25 point higher than 6 months earlier (the fed funds rate; the New York Fed's discount rate before July 1954).", _fed),
    ("payrolls_fell", "Payrolls fell",
     "The latest jobs report showed fewer jobs than the month before (nonfarm payrolls, from 1939).", _payrolls),
    ("unemployment_rising", "Unemployment is rising",
     "The 3-month average unemployment rate is 0.5 point or more above its low of the prior 12 months (the Sahm rule, from 1948).", _sahm),
    ("inflation_3", "Inflation is 3% or higher",
     "Consumer prices are up 3% or more from a year earlier (CPI, from 1920).", _cpi),
    ("oil_spike", "Oil prices spiked",
     "Crude oil is 50% or more above its price a year earlier (West Texas Intermediate, from 1946).", _oil),
    ("credit_widening", "Credit stress is building",
     "The gap between Baa and Aaa corporate bond yields widened by 0.25 point or more in 6 months (Moody's, from 1919).", _credit),
    ("eqgdp_record", "Stocks are worth a record share of the economy",
     "The stock market's value as a share of GDP is at or within 5% of its highest level up to then (Fed Z.1 and GDP, "
     "yearly from 1947 and quarterly from 1951, read when published).", _eqgdp),
    ("cape_30", "Stocks are priced very high",
     "The S&P 500 costs 30 times or more its 10-year average earnings, after inflation (Shiller's CAPE, from 1881).", _cape),
    ("yields_high", "Long-term yields are at 15-year highs",
     "The 10-year yield is within 0.25 point of its highest monthly level in 15 years (long-term rate from 1871).", _ylong),
    ("tech_breaking", "Tech is breaking while the index holds",
     "The Nasdaq Composite is 10% or more below its record while the S&P 500 is less than 10% below its own (from 1971).", _tech),
    ("curve_inverted", "The yield curve was recently inverted",
     "The 10-year yield was below the 3-month Treasury bill yield in at least one month of the past 24 (monthly averages, from 1934).", _inverted),
    ("near_record", "Stocks are near their record",
     "The S&P 500 is less than 10% below its record high.", _near),
    ("momentum", "Stocks rose strongly over the past year",
     "The S&P 500 is up 10% or more from 12 months earlier.", _mom),
    ("layoffs_low", "Layoffs are very low",
     "Weekly jobless claims are at their lowest in 2 years (monthly average, from 1967).", _claims),
    ("earnings_up", "Company earnings are growing fast",
     "S&P 500 earnings are up 10% or more from a year earlier (Shiller's data, read with a 3-month lag).", _earn),
    ("fed_and_valuations", "Fed raising rates while stocks are priced very high",
     "Both “The Fed is raising rates” and “Stocks are priced very high” hold.", _both(_fed, _cape)),
    ("jobs_and_record", "Payrolls fell while stocks sat near their record",
     "Both “Payrolls fell” and “Stocks are near their record” hold.", _both(_payrolls, _near)),
    ("yields_and_valuations", "15-year-high yields while stocks are priced very high",
     "Both “Long-term yields are at 15-year highs” and “Stocks are priced very high” hold.", _both(_ylong, _cape)),
]


# ---------------------------------------------------------------- today's readings

def _fmtk(v: float) -> str:
    return f"{'+' if v > 0 else '−' if v < 0 else ''}{abs(v):,.0f}k"


def now_readings(X: Data, mk_now: dict, today: dt.date) -> dict:
    """key -> {on, text, asof}. Uses the freshest data: the daily target range and 10-year yield, the latest
    monthly releases, and today's S&P 500 close."""
    out: dict = {}
    cur = today.isoformat()[:7]

    tgt = X.fred_rows.get("DFEDTARU") or []
    if tgt:
        then = (today - dt.timedelta(days=182)).isoformat()
        prior = [r for r in tgt if r[0] <= then]
        if prior:
            c = tgt[-1][1] - prior[-1][1]
            out["fed_hiking"] = {"on": c >= 0.25, "asof": tgt[-1][0],
                                 "text": f"Target range top {tgt[-1][1]:.2f}%, {'+' if c >= 0 else '−'}{abs(c):.2f} pt over 6 months"}
    L = latest(X.payems)
    if L and madd(L, -1) in X.payems:
        c = X.payems[L] - X.payems[madd(L, -1)]
        out["payrolls_fell"] = {"on": c < 0, "asof": L + "-01", "text": f"{_fmtk(c)} jobs in {mlabel(L)}"}
    L = latest(X.unrate)
    if L:
        s = X.sahm(L)
        if s is not None:
            out["unemployment_rising"] = {"on": s >= 0.5, "asof": L + "-01",
                                          "text": f"Unemployment {X.unrate[L]:.1f}% in {mlabel(L)}; Sahm reading {s:+.2f} pt"}
    ys = [m for m in X.cpi if X.yoy(X.cpi, m) is not None]
    if ys:
        L = max(ys)
        y = X.yoy(X.cpi, L)
        out["inflation_3"] = {"on": y >= 3.0, "asof": L + "-01", "text": f"CPI up {y:.1f}% in the year to {mlabel(L)}"}
    ys = [m for m in X.wti if X.yoy(X.wti, m) is not None]
    if ys:
        L = max(ys)
        y = X.yoy(X.wti, L)
        out["oil_spike"] = {"on": y >= 50, "asof": L + "-01", "text": f"Oil ${X.wti[L]:.0f} in {mlabel(L)}, {y:+.0f}% from a year earlier"}
    ys = [m for m in X.credit if X.chg(X.credit, m, 6) is not None]
    if ys:
        L = max(ys)
        c = X.chg(X.credit, L, 6)
        out["credit_widening"] = {"on": c >= 0.25, "asof": L + "-01",
                                  "text": f"Baa−Aaa gap {X.credit[L]:.2f} pt in {mlabel(L)}, {c:+.2f} pt over 6 months"}
    if X.eqgdp:
        q = max(X.eqgdp)
        v, mx = X.eqgdp[q], max(X.eqgdp.values())
        qlab = f"Q{(int(q[5:7]) - 1) // 3 + 1} {q[:4]}"
        out["eqgdp_record"] = {"on": v >= 0.95 * mx, "asof": q + "-01",
                               "text": f"{v:.0f}% of GDP in {qlab}" + (f", the highest since the data begin ({min(X.eqgdp)[:4]})" if v >= mx
                                                                     else f"; record {mx:.0f}%")}
    L = latest(X.cape)
    if L:
        out["cape_30"] = {"on": X.cape[L] >= 30, "asof": L + "-01", "text": f"CAPE {X.cape[L]:.1f} ({mlabel(L)})"}
    d10 = X.fred_rows.get("DGS10") or []
    prior = X.window(X.ltr, cur, 180, 1)
    if d10 and len(prior) >= 170:
        mx = max(prior)
        v = d10[-1][1]
        out["yields_high"] = {"on": v >= mx - 0.25, "asof": d10[-1][0],
                              "text": f"10-year {v:.2f}%; 15-year monthly high {mx:.2f}%"}
    if X.ixic_now and mk_now.get("dd") is not None:
        d, n = X.ixic_now
        out["tech_breaking"] = {"on": mk_now["dd"] > -10 and n <= -10, "asof": d,
                                "text": f"Nasdaq {abs(n):.1f}% below its record; S&P 500 {abs(mk_now['dd']):.1f}% below its own"}
    t3m = X.fred_rows.get("T10Y3M") or []
    if t3m:
        months = [madd(cur, -j) for j in range(1, 24)]
        inv = [m for m in months if X.curve.get(m) is not None and X.curve[m] < 0]
        on = t3m[-1][1] < 0 or bool(inv)
        last_inv = max(inv) if inv else None
        out["curve_inverted"] = {"on": on, "asof": t3m[-1][0],
                                 "text": f"10-year minus 3-month {t3m[-1][1]:+.2f} pt now" + (f"; last inverted month {mlabel(last_inv)}" if last_inv else
                                                                                       "; not inverted in the past 24 months")}
    if mk_now.get("dd") is not None:
        out["near_record"] = {"on": mk_now["dd"] > -10, "asof": mk_now["day"], "text": f"{abs(mk_now['dd']):.1f}% below the record"}
    if mk_now.get("mom12") is not None:
        out["momentum"] = {"on": mk_now["mom12"] >= 10, "asof": mk_now["day"], "text": f"{mk_now['mom12']:+.1f}% over 12 months"}
    icsa = X.fred_rows.get("ICSA") or []
    if len(icsa) >= 4:
        v4 = sum(r[1] for r in icsa[-4:]) / 4
        Lm = icsa[-1][0][:7]
        prior = X.window(X.claims, Lm, 24, 1)
        if len(prior) >= 22:
            scale = 1000 if v4 > 5000 else 1
            out["layoffs_low"] = {"on": v4 <= min(prior), "asof": icsa[-1][0],
                                  "text": f"{v4 / scale:,.0f}k a week (4-week average); 2-year monthly low {min(prior) / scale:,.0f}k"}
    ys = [m for m in X.earn if X.yoy(X.earn, m) is not None]
    if ys:
        L = max(ys)
        y = X.yoy(X.earn, L)
        out["earnings_up"] = {"on": y >= 10, "asof": L + "-01", "text": f"Earnings {y:+.0f}% in the year to {mlabel(L)}"}
    for key, a, b in (("fed_and_valuations", "fed_hiking", "cape_30"), ("jobs_and_record", "payrolls_fell", "near_record"),
                      ("yields_and_valuations", "yields_high", "cape_30")):
        if a in out and b in out:
            out[key] = {"on": out[a]["on"] and out[b]["on"], "asof": max(out[a]["asof"], out[b]["asof"]),
                        "text": f"{out[a]['text']}; {out[b]['text']}"}
    for v in out.values():  # a true minus sign before numbers
        v["text"] = re.sub(r"(^|[\s(;])-(?=\d)", "\\1\u2212", v["text"])
    return out


# ---------------------------------------------------------------- counting

def episodes(months: list[str]) -> list[list[str]]:
    """Runs of consecutive months, as [first, last]."""
    runs: list[list[str]] = []
    for m in months:
        if runs and madd(runs[-1][1], 1) == m:
            runs[-1][1] = m
        else:
            runs.append([m, m])
    return runs


def run_label(r: list[str]) -> str:
    a, b = r
    if a == b:
        return mlabel(a)
    if a[:4] == b[:4]:
        return f"{MON[int(a[5:7]) - 1]}–{MON[int(b[5:7]) - 1]} {a[:4]}"
    return f"{mlabel(a)} – {mlabel(b)}"


def compute(D, X: Data, market_at, last_k: int, every: dict, now: dict, horizons=(1, 3, 6, 12, 36)) -> list[dict]:
    """D: odds.Daily; market_at(k) -> market measures at month-end k; every: {h: summary of all months}.
    Three years (36 months) is added because valuation stories play out slowly."""
    every = dict(every)
    for h in horizons:
        if h not in every:
            every[h] = summarize([D.outcome(k, h) for k in range(0, last_k - h + 1)])
    out = []
    mk_cache = {k: market_at(k) for k in range(1, last_k + 1)}
    for key, title, rule, test in NARRATIVES:
        on_months = []
        since = None
        for k in range(1, last_k + 1):
            m = D.months[k]
            r = test(X, m, mk_cache[k])
            if r is None:
                continue
            since = since or m
            if r:
                on_months.append(k)
        res = {"key": key, "title": title, "rule": rule, "since": since, "now": now.get(key),
               "months": len(on_months), "h": {}}
        if not on_months:
            out.append(res)
            continue
        runs = episodes([D.months[k] for k in on_months])
        res["episodes"] = [run_label(r) for r in runs]
        res["n_episodes"] = len(runs)
        for h in horizons:
            s = summarize([D.outcome(k, h) for k in on_months if k + h <= last_k])
            if s:
                res["h"][str(h)] = {x: s[x] for x in ("n", "p_up", "p_down", "median", "p_drop10", "p_rally10", "p_high", "p_bear", "n_bear")}
                a = every.get(h)
                if a:
                    res["h"][str(h)]["edge"] = None if s["p_up"] is None or a["p_up"] is None else round(s["p_up"] - a["p_up"], 1)
        o12 = [(D.months[k], D.outcome(k, 12)["ret"]) for k in on_months if k + 12 <= last_k]
        if o12:
            lo, hi = min(o12, key=lambda x: x[1]), max(o12, key=lambda x: x[1])
            res["worst12"] = {"month": lo[0], "label": mlabel(lo[0]), "ret": round(lo[1], 1)}
            res["best12"] = {"month": hi[0], "label": mlabel(hi[0]), "ret": round(hi[1], 1)}
        e12 = (res["h"].get("12") or {}).get("edge")
        n12 = (res["h"].get("12") or {}).get("n") or 0
        res["few"] = res["n_episodes"] < FEW_EPISODES or n12 < 24

        def lean_of(e):
            return "few" if res["few"] else "none" if e is None or abs(e) < LEAN_PTS else "against" if e < 0 else "for"
        res["leans"] = {h: lean_of(v.get("edge")) for h, v in res["h"].items()}
        res["lean"] = lean_of(e12)
        out.append(res)
    return out
