"""Headwinds scoreboard: ten pillars scored 0-100 by fixed, published rules (no judgement, no AI).

Each component maps one reading to a 0-100 pressure score, either by its percentile in its own
10-year history or by fixed bands listed next to it. A pillar's score is the mean of its available
components. Levels: Severe >= 75, Elevated >= 60, Watch >= 40, Calm below 40. The same rules run
on the data as it stood 28 days earlier to show the direction of travel.
"""
from __future__ import annotations

import datetime as dt

from . import compute as C
from . import config

LEVELS = [(75, "Severe"), (60, "Elevated"), (40, "Watch"), (0, "Calm")]


def level(score: float | None) -> str | None:
    if score is None:
        return None
    return next(name for cut, name in LEVELS if score >= cut)


def band_up(x, cuts):
    """Higher reading = more pressure. cuts: [(threshold, score), ..., (None, score)]."""
    if x is None:
        return None
    for t, s in cuts:
        if t is None or x < t:
            return s
    return cuts[-1][1]


def band_down(x, cuts):
    """Lower reading = more pressure. cuts: [(threshold, score), ..., (None, score)] tested as x > threshold."""
    if x is None:
        return None
    for t, s in cuts:
        if t is None or x > t:
            return s
    return cuts[-1][1]


DD = [(-5, 10), (-10, 35), (-20, 60), (-30, 80), (None, 95)]          # drawdown from 3-year peak, %
INFL = [(2.0, 10), (2.5, 30), (3.0, 55), (3.5, 75), (None, 90)]       # inflation rate, %


def cuts_text(cuts, up=True) -> str:
    parts = []
    for t, s in cuts:
        parts.append(f"{s} otherwise" if t is None else (f"{s} below {t}" if up else f"{s} above {t}"))
    return "; ".join(parts)


class View:
    """Read the data as it stood on a given date (observations released by then)."""

    def __init__(self, fred: dict, markets: dict, cboe: dict, baskets: dict, failures: list, sec_flags: dict, asof: dt.date):
        self.fred_raw, self.markets, self.cboe_raw, self.baskets = fred, markets, cboe, baskets
        self.failures, self.sec_flags, self.asof = failures, sec_flags, asof
        self._fc = {}

    def fred(self, sid):
        if sid in self._fc:
            return self._fc[sid]
        rows = self.fred_raw.get(sid) or []
        freq = C.infer_freq(rows) if rows else "M"
        cut = (self.asof - dt.timedelta(days=C.RELEASE_LAG[freq])).isoformat()
        out = [x for x in rows if x[0] <= cut]
        self._fc[sid] = out
        return out

    def last(self, sid):
        rows = self.fred(sid)
        return rows[-1][1] if rows else None

    def yoy(self, sid):
        rows = self.fred(sid)
        if not rows:
            return None
        y = C.pct_change_series(rows[-400:] if C.infer_freq(rows) == "D" else rows, C.infer_freq(rows), 12)
        return y[-1][1] if y and y[-1][0] == rows[-1][0] else None

    def ann(self, sid, months):
        return C.annualized(self.fred(sid), months)

    def pct(self, sid, years=10):
        return C.percentile(self.fred(sid), years)

    def change(self, sid, days):
        rows = self.fred(sid)
        if not rows:
            return None
        b = C.on_or_before(rows, (C.day(rows[-1][0]) - dt.timedelta(days=days)).isoformat(), 45)
        return rows[-1][1] - b[1] if b else None

    def payroll_avg3(self):
        rows = self.fred("PAYEMS")
        if len(rows) < 4:
            return None
        return (rows[-1][1] - rows[-4][1]) / 3

    def unemp_rise(self):
        rows = self.fred("UNRATE")
        if len(rows) < 13:
            return None
        return rows[-1][1] - min(v for _, v in rows[-13:])

    def series(self, sym):
        s = (self.markets.get(sym) or {}).get("_series") or []
        cut = self.asof.isoformat()
        return [x for x in s if x[0] <= cut]

    def dd(self, sym):
        return C.drawdown(self.series(sym))[0]

    def basket_dd(self, name):
        rows = [x for x in self.baskets.get(name, []) if x[0] <= self.asof.isoformat()]
        return C.drawdown(rows)[0]

    def mchg(self, sym, days):
        s = self.series(sym)
        if not s:
            return None
        b = C.on_or_before(s, (C.day(s[-1][0]) - dt.timedelta(days=days)).isoformat(), 7)
        return (s[-1][1] / b[1] - 1) * 100 if b else None

    def share_off(self, syms, cut=-30):
        vals = [self.dd(s) for s in syms]
        vals = [v for v in vals if v is not None]
        return 100 * sum(1 for v in vals if v <= cut) / len(vals) if vals else None

    def breadth200(self):
        n = above = 0
        for sym, m in self.markets.items():
            if m.get("group") in ("rate", "vol", "macro"):
                continue
            s = self.series(sym)
            if len(s) < 200:
                continue
            ma = sum(c for _, c in s[-200:]) / 200
            n += 1
            above += s[-1][1] > ma
        return 100 * above / n if n else None

    def cboe(self, name):
        rows = self.cboe_raw.get(name) or []
        cut = self.asof.isoformat()
        return [x for x in rows if x[0] <= cut]

    def vix_ratio(self):
        a, b = self.cboe("VIX"), self.cboe("VIX3M")
        if not a or not b or a[-1][0] != b[-1][0]:
            return None
        return a[-1][1] / b[-1][1]

    def failures_ytd(self):
        y = str(self.asof.year)
        return sum(1 for f in self.failures if f["closed"][:4] == y and f["closed"] <= self.asof.isoformat())


def fmt(v, unit="", dp=1):
    if v is None:
        return "n/a"
    s = f"{v:,.{dp}f}"
    return s.replace("-", "−") + unit


# (pillar key, title, [components]); component = (label, getter(view) -> value, scorer(value) -> score, value formatter, rule text)
def P(v: View):
    pct_rule = "score = percentile of the reading in its own 10-year history"
    return [
        ("fed", "Fed and interest rates", [
            ("Fed funds target, change over 12 months", v.change("DFEDTARU", 365),
             lambda x: band_up(x, [(-0.5, 10), (0, 25), (0.25, 45), (0.5, 65), (1.0, 80), (None, 95)]), lambda x: fmt(x, " pt", 2),
             "10 below -0.5 pt; 25 below 0; 45 below +0.25; 65 below +0.5; 80 below +1.0; 95 otherwise"),
            ("10-year Treasury yield", v.pct("DGS10"), lambda x: x, lambda x: fmt(x, " pctile", 0), pct_rule),
            ("10-year real yield", v.pct("DFII10"), lambda x: x, lambda x: fmt(x, " pctile", 0), pct_rule),
            ("30-year mortgage rate", v.pct("MORTGAGE30US"), lambda x: x, lambda x: fmt(x, " pctile", 0), pct_rule),
            ("10-year term premium", v.pct("THREEFYTP10"), lambda x: x, lambda x: fmt(x, " pctile", 0), pct_rule),
        ]),
        ("inflation", "Inflation", [
            ("Core PCE, 12 months", v.yoy("PCEPILFE"), lambda x: band_up(x, INFL), lambda x: fmt(x, "%"), cuts_text(INFL)),
            ("Core CPI, 3 months annualized", v.ann("CPILFESL", 3), lambda x: band_up(x, INFL), lambda x: fmt(x, "%"), cuts_text(INFL)),
            ("Sticky-price CPI, 12 months", v.last("STICKCPIM159SFRBATL"), lambda x: band_up(x, INFL), lambda x: fmt(x, "%"), cuts_text(INFL)),
            ("5-year breakeven inflation", v.last("T5YIE"), lambda x: band_up(x, [(2.0, 15), (2.3, 35), (2.6, 60), (2.9, 80), (None, 95)]),
             lambda x: fmt(x, "%", 2), "15 below 2.0; 35 below 2.3; 60 below 2.6; 80 below 2.9; 95 otherwise"),
            ("1-year expected inflation (Cleveland Fed)", v.last("EXPINF1YR"), lambda x: band_up(x, [(2.3, 20), (2.7, 45), (3.1, 70), (None, 90)]),
             lambda x: fmt(x, "%", 2), "20 below 2.3; 45 below 2.7; 70 below 3.1; 90 otherwise"),
        ]),
        ("jobs", "Jobs and growth", [
            ("Payrolls, 3-month average change", v.payroll_avg3(), lambda x: band_down(x, [(150, 10), (75, 30), (25, 55), (0, 75), (None, 90)]),
             lambda x: fmt(x, "k", 0), "10 above 150k; 30 above 75k; 55 above 25k; 75 above 0; 90 otherwise"),
            ("Sahm rule (real time)", v.last("SAHMREALTIME"), lambda x: band_up(x, [(0.2, 15), (0.35, 40), (0.5, 65), (None, 90)]),
             lambda x: fmt(x, " pt", 2), "15 below 0.2; 40 below 0.35; 65 below 0.5; 90 otherwise"),
            ("Unemployment rate, rise from 12-month low", v.unemp_rise(), lambda x: band_up(x, [(0.2, 15), (0.4, 40), (0.6, 65), (None, 90)]),
             lambda x: fmt(x, " pt", 1), "15 below 0.2 pt; 40 below 0.4; 65 below 0.6; 90 otherwise"),
            ("Initial jobless claims", v.pct("ICSA"), lambda x: x, lambda x: fmt(x, " pctile", 0), pct_rule),
            ("GDPNow estimate", v.last("GDPNOW"), lambda x: band_down(x, [(2.5, 10), (1.5, 30), (0.5, 55), (0, 75), (None, 90)]),
             lambda x: fmt(x, "%"), "10 above 2.5%; 30 above 1.5; 55 above 0.5; 75 above 0; 90 otherwise"),
        ]),
        ("credit", "Credit", [
            ("High-yield bond spread", v.pct("BAMLH0A0HYM2"), lambda x: x, lambda x: fmt(x, " pctile", 0), pct_rule),
            ("High-yield spread, 3-month change", v.change("BAMLH0A0HYM2", 91), lambda x: band_up(x, [(-0.25, 10), (0, 30), (0.5, 55), (1.0, 75), (None, 90)]),
             lambda x: fmt(x, " pt", 2), "10 below -0.25 pt; 30 below 0; 55 below +0.5; 75 below +1.0; 90 otherwise"),
            ("CCC-and-lower spread", v.pct("BAMLH0A3HYC"), lambda x: x, lambda x: fmt(x, " pctile", 0), pct_rule),
            ("Credit card delinquency", v.pct("DRCCLACBS"), lambda x: x, lambda x: fmt(x, " pctile", 0), pct_rule),
            ("Commercial real estate delinquency", v.pct("DRCRELEXFACBS"), lambda x: x, lambda x: fmt(x, " pctile", 0), pct_rule),
            ("Banks tightening business-loan standards", v.last("DRTSCILM"), lambda x: band_up(x, [(0, 15), (10, 40), (25, 65), (None, 90)]),
             lambda x: fmt(x, "% net"), "15 below 0; 40 below 10; 65 below 25; 90 otherwise"),
            ("BDC fund (BIZD), from 3-year peak", v.dd("BIZD"), lambda x: band_down(x, DD), lambda x: fmt(x, "%"), cuts_text(DD, up=False)),
        ]),
        ("banks", "Banks", [
            ("US bank failures this year", v.failures_ytd(), lambda x: band_up(x, [(1, 10), (3, 30), (6, 55), (11, 75), (None, 90)]),
             lambda x: fmt(x, "", 0), "10 for none; 30 below 3; 55 below 6; 75 below 11; 90 otherwise"),
            ("Regional bank stocks (KRE), from 3-year peak", v.dd("KRE"), lambda x: band_down(x, DD), lambda x: fmt(x, "%"), cuts_text(DD, up=False)),
            ("Bank deposits, 12 months", v.yoy("DPSACBW027SBOG"), lambda x: band_down(x, [(4, 15), (2, 35), (0, 55), (None, 80)]),
             lambda x: fmt(x, "%"), "15 above 4%; 35 above 2; 55 above 0; 80 otherwise"),
            ("St. Louis Fed financial stress index", v.last("STLFSI4"), lambda x: band_up(x, [(-0.5, 10), (0, 30), (1, 60), (2, 80), (None, 95)]),
             lambda x: fmt(x, "", 2), "10 below -0.5; 30 below 0; 60 below 1; 80 below 2; 95 otherwise"),
        ]),
        ("ai", "AI ecosystem", [
            ("AI leaders, equal-weight basket from peak", v.basket_dd("ai"), lambda x: band_down(x, DD), lambda x: fmt(x, "%"), cuts_text(DD, up=False)),
            ("Share of 20 AI names 30%+ below peak", v.share_off(config.AI_WIDE), lambda x: band_up(x, [(20, 20), (40, 45), (60, 70), (None, 90)]),
             lambda x: fmt(x, "%", 0), "20 below 20%; 45 below 40; 70 below 60; 90 otherwise"),
            ("CoreWeave, from peak", v.dd("CRWV"), lambda x: band_down(x, DD), lambda x: fmt(x, "%"), cuts_text(DD, up=False)),
            ("Oracle, from 3-year peak", v.dd("ORCL"), lambda x: band_down(x, DD), lambda x: fmt(x, "%"), cuts_text(DD, up=False)),
        ] + ([("Late-filing notices among watched companies (120 days)", v.sec_flags.get("late", 0),
               lambda x: band_up(x, [(1, 10), (2, 70), (None, 90)]), lambda x: fmt(x, "", 0), "10 for none; 70 for one; 90 for two or more")]
             if v.sec_flags.get("enabled") else [])),
        ("semis", "Memory and chips", [
            ("Chip index (SOX), from peak", v.dd("^SOX"), lambda x: band_down(x, DD), lambda x: fmt(x, "%"), cuts_text(DD, up=False)),
            ("Memory makers, equal-weight basket from peak", v.basket_dd("memory"), lambda x: band_down(x, DD), lambda x: fmt(x, "%"), cuts_text(DD, up=False)),
            ("KOSPI, from peak", v.dd("^KS11"), lambda x: band_down(x, DD), lambda x: fmt(x, "%"), cuts_text(DD, up=False)),
            ("Chip index, 1-month change", v.mchg("^SOX", 30), lambda x: band_down(x, [(5, 15), (0, 35), (-5, 55), (-10, 75), (None, 90)]),
             lambda x: fmt(x, "%"), "15 above +5%; 35 above 0; 55 above -5; 75 above -10; 90 otherwise"),
        ]),
        ("volatility", "Volatility and breadth", [
            ("VIX", C.percentile(v.cboe("VIX")), lambda x: x, lambda x: fmt(x, " pctile", 0), pct_rule),
            ("VIX term structure (VIX / VIX3M)", v.vix_ratio(), lambda x: band_up(x, [(0.85, 15), (0.95, 40), (1.0, 65), (None, 90)]),
             lambda x: fmt(x, "", 2), "15 below 0.85; 40 below 0.95; 65 below 1.0 (backwardation above 1); 90 otherwise"),
            ("VVIX (volatility of the VIX)", C.percentile(v.cboe("VVIX")), lambda x: x, lambda x: fmt(x, " pctile", 0), pct_rule),
            ("Chicago Fed financial conditions", v.last("NFCI"), lambda x: band_up(x, [(-0.5, 10), (-0.25, 30), (0, 55), (None, 85)]),
             lambda x: fmt(x, "", 2), "10 below -0.5; 30 below -0.25; 55 below 0; 85 otherwise"),
            ("Tracked assets above their 200-day average", v.breadth200(), lambda x: band_down(x, [(60, 15), (45, 40), (30, 65), (None, 85)]),
             lambda x: fmt(x, "%", 0), "15 above 60%; 40 above 45; 65 above 30; 85 otherwise"),
        ]),
        ("valuation", "Valuation", [
            ("Corporate equity value to GDP, percentile since 1951", v.equity_gdp_pct(), lambda x: x, lambda x: fmt(x, " pctile", 0),
             "score = percentile of the ratio since 1951 (Fed Z.1 and BEA)"),
            ("High-yield spread tightness (complacency)", (100 - v.pct("BAMLH0A0HYM2")) if v.pct("BAMLH0A0HYM2") is not None else None,
             lambda x: x, lambda x: fmt(x, "", 0), "score = 100 minus the spread's 10-year percentile"),
        ]),
        ("energy", "Energy and the dollar", [
            ("Brent crude, 12-month change", v.mchg("BZ=F", 365), lambda x: band_up(x, [(-20, 10), (0, 30), (20, 55), (50, 75), (None, 90)]),
             lambda x: fmt(x, "%"), "10 below -20%; 30 below 0; 55 below +20; 75 below +50; 90 otherwise"),
            ("Brent crude (EIA)", v.pct("DCOILBRENTEU"), lambda x: x, lambda x: fmt(x, " pctile", 0), pct_rule),
            ("Dollar index, 3-month change", v.mchg("DX-Y.NYB", 91), lambda x: band_up(x, [(-5, 20), (0, 35), (3, 50), (6, 70), (None, 85)]),
             lambda x: fmt(x, "%"), "20 below -5%; 35 below 0; 50 below +3; 70 below +6; 85 otherwise"),
        ]),
    ]


def _equity_gdp_pct(self):
    eq, gdp = self.fred("NCBEILQ027S"), self.fred("GDP")
    if not eq or not gdp:
        return None
    g = {d: v for d, v in gdp}
    ratio = [[d, v / (g[d] * 1000) * 100] for d, v in eq if d in g and g[d]]
    if len(ratio) < 40:
        return None
    last = ratio[-1][1]
    return round(sum(1 for _, x in ratio if x < last) / len(ratio) * 100, 1)


View.equity_gdp_pct = _equity_gdp_pct


def score_all(fred, markets, cboe, baskets, failures, sec_flags, today: dt.date) -> dict:
    now_v = View(fred, markets, cboe, baskets, failures, sec_flags, today)
    then_v = View(fred, markets, cboe, baskets, failures, sec_flags, today - dt.timedelta(days=28))
    pillars = []
    for (key, title, comps), (_, _, comps_then) in zip(P(now_v), P(then_v)):
        rows, scores, then_scores = [], [], []
        for (label, val, scorer, f, rule), (_, val_then, scorer_then, _, _) in zip(comps, comps_then):
            sc = scorer(val) if val is not None else None
            sc_then = scorer_then(val_then) if val_then is not None else None
            rows.append({"label": label, "value": None if val is None else round(val, 3), "text": f(val),
                         "score": None if sc is None else round(sc), "score_4w": None if sc_then is None else round(sc_then), "rule": rule})
            if sc is not None:
                scores.append(sc)
            if sc_then is not None:
                then_scores.append(sc_then)
        s = round(sum(scores) / len(scores)) if scores else None
        s4 = round(sum(then_scores) / len(then_scores)) if then_scores else None
        pillars.append({"key": key, "title": title, "score": s, "level": level(s), "score_4w": s4, "level_4w": level(s4),
                        "trend": None if s is None or s4 is None else ("worse" if s - s4 >= 5 else "better" if s4 - s >= 5 else "steady"),
                        "components": rows, "coverage": f"{len(scores)} of {len(rows)}"})
    valid = [p["score"] for p in pillars if p["score"] is not None]
    valid4 = [p["score_4w"] for p in pillars if p["score_4w"] is not None]
    return {
        "pillars": pillars,
        "overall": round(sum(valid) / len(valid)) if valid else None,
        "overall_4w": round(sum(valid4) / len(valid4)) if valid4 else None,
        "counts": {name: sum(1 for p in pillars if p["level"] == name) for _, name in LEVELS},
        "levels": [{"min": c, "name": n} for c, n in LEVELS],
    }
