"""Build the published data files.

    python -m engine.build --out site/data --cache cache [--pace MINUTES | --pace cloud]

Fetch every source (in parallel, from cache when fresh), cross-check, compute, and write
latest.json, charts_macro.json, charts_markets.json, news.json, odds.json, yields.json, lens.json
and version.json. --pace is the expected time to the next build: prices, yields and news are kept
a little less than that, so each build fetches fresh ones. A file whose content has not changed is
left as it is, and version.json lists a short fingerprint of each file so pages reload only what changed.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from . import __version__, config, credit, earnings, events, filings, indexes, lens, newsproc, odds, pace, scoreboard, sources, yields
from . import compute as C
from .util import Cache, Health, iso, parse_iso, to_et, utcnow


def _r(x, n=2):
    return None if x is None else round(x, n)


def _public(d: dict) -> dict:
    return {k: v for k, v in d.items() if not k.startswith("_")}


# ---------------------------------------------------------------- validation

def validate(series: dict, markets: dict, cboe: dict, nyfed: dict, treasury: dict, health: Health, today: dt.date):
    for sid, s in series.items():
        if s.get("missing"):
            health.check(f"{sid} present", False, "no data from FRED and no cached copy")
        elif not s.get("valid", True):
            health.check(f"{sid} in plausible range", False, f"latest raw value outside {config.FRED_BY_ID[sid].lo}..{config.FRED_BY_ID[sid].hi}")

    def same_day(rows, d):
        hit = C.on_or_before(rows or [], d, 0)
        return hit[1] if hit else None

    s10 = series.get("DGS10") or {}
    if s10.get("date") and "^TNX" in markets:
        y = same_day(markets["^TNX"]["_series"], s10["date"])
        if y is not None:
            diff = abs(y - s10["value"])
            health.check("10-year yield: FRED vs Yahoo (Cboe ^TNX)", diff <= 0.08, f"{s10['value']:.2f} vs {y:.2f} on {s10['date']} (diff {diff:.2f})")
    curve = (treasury or {}).get("curve") or []
    if s10.get("date") and curve:
        row = next((c for c in reversed(curve) if c["date"] == s10["date"]), None)
        if row and "10 Yr" in row["y"]:
            diff = abs(row["y"]["10 Yr"] - s10["value"])
            health.check("10-year yield: FRED vs Treasury", diff <= 0.02, f"{s10['value']:.2f} vs {row['y']['10 Yr']:.2f} on {s10['date']}")
    eff = series.get("EFFR") or {}
    ny = dict((nyfed or {}).get("EFFR") or [])
    if eff.get("date") and eff["date"] in ny:
        diff = abs(ny[eff["date"]] - eff["value"])
        health.check("Effective fed funds: FRED vs New York Fed", diff <= 0.02, f"{eff['value']:.2f} vs {ny[eff['date']]:.2f} on {eff['date']}")
    lo, hi = (series.get("DFEDTARL") or {}).get("value"), (series.get("DFEDTARU") or {}).get("value")
    if lo is not None and hi is not None:
        health.check("Fed target range is 0.25 point wide", abs(hi - lo - 0.25) < 1e-6, f"{lo:.2f} to {hi:.2f}")
        if eff.get("value") is not None:
            health.check("Effective fed funds inside the target range", lo <= eff["value"] <= hi, f"{eff['value']:.2f} in {lo:.2f}-{hi:.2f}")
    vix = (cboe or {}).get("VIX") or []
    if vix and "^VIX" in markets:
        y = same_day(markets["^VIX"]["_series"], vix[-1][0])
        if y is not None:
            diff = abs(y - vix[-1][1])
            health.check("VIX close: Cboe vs Yahoo", diff <= 0.5, f"{vix[-1][1]:.2f} vs {y:.2f} on {vix[-1][0]}")
    br = series.get("DCOILBRENTEU") or {}
    if br.get("date") and "BZ=F" in markets:
        y = same_day(markets["BZ=F"]["_series"], br["date"])
        if y:
            gap = abs(y / br["value"] - 1) * 100
            # Physical cargoes can trade well above or below the futures contract when supply is disrupted (10% and more
            # in 2022), so this only catches gross errors: wrong units, a wrong series or a frozen feed.
            health.check("Brent: EIA spot vs ICE futures", gap <= 15, f"${br['value']:.2f} vs ${y:.2f} on {br['date']} ({gap:.1f}% apart; spot and futures differ)")
    stale_m = [m["sym"] for m in markets.values() if (today - C.day(m["date"])).days > 5]
    health.check("Market prices updated within 5 days", not stale_m, ", ".join(stale_m) if stale_m else f"{len(markets)} symbols current")
    stale_f = [sid for sid, s in series.items() if s.get("stale")]
    health.check("Economic series within their release cycle", not stale_f, ", ".join(stale_f) if stale_f else f"{len(series)} series current")


# ---------------------------------------------------------------- pieces of the page

def fed_range(series):
    lo, hi = (series.get("DFEDTARL") or {}).get("value"), (series.get("DFEDTARU") or {}).get("value")
    return None if lo is None or hi is None else f"{lo:.2f}–{hi:.2f}%"


def equity_gdp(fred_rows):
    eq, gdp = fred_rows.get("NCBEILQ027S") or [], fred_rows.get("GDP") or []
    g = {d: v for d, v in gdp}
    ratio = [[d, round(v / (g[d] * 1000) * 100, 1)] for d, v in eq if d in g and g[d]]
    if not ratio:
        return None
    last = ratio[-1][1]
    return {"value": last, "date": ratio[-1][0], "pct_since_1951": round(sum(1 for _, x in ratio if x < last) / len(ratio) * 100, 1),
            "max": max(x for _, x in ratio), "max_date": max(ratio, key=lambda r: r[1])[0], "rows": ratio}


def cftc_summary(cftc: dict) -> list[dict]:
    out = []
    for code, d in (cftc or {}).items():
        rows = [r for r in d["rows"] if r["oi"]]
        if not rows:
            continue
        lev = [[r["date"], (r["lev_long"] - r["lev_short"]) / r["oi"] * 100] for r in rows]
        am = [[r["date"], (r["am_long"] - r["am_short"]) / r["oi"] * 100] for r in rows]
        out.append({"code": code, "name": d["name"], "date": rows[-1]["date"],
                    "lev_net": _r(lev[-1][1], 1), "lev_pct": C.percentile(lev, 3), "lev_chg": _r(lev[-1][1] - lev[-2][1], 1) if len(lev) > 1 else None,
                    "am_net": _r(am[-1][1], 1), "am_pct": C.percentile(am, 3), "am_chg": _r(am[-1][1] - am[-2][1], 1) if len(am) > 1 else None,
                    "lev_rows": [[a, _r(b, 2)] for a, b in lev], "am_rows": [[a, _r(b, 2)] for a, b in am]})
    return out


def pyears(s: dict) -> str:
    """The span a percentile covers: "10 years", or less where the source keeps less history."""
    y = s.get("pct_years")
    return "10 years" if not y or y >= 9.5 else f"{max(1, round(y))} years"


def failures_table(fdic: dict, today: dt.date) -> list[dict]:
    det = (fdic or {}).get("details") or {}
    out = []
    for f in (fdic or {}).get("list") or []:
        if int(f["closed"][:4]) < today.year - 2:
            continue
        d = det.get(str(int(f["cert"]))) if f["cert"].isdigit() else None
        out.append({**f, "assets_k": d.get("QBFASSET") if d else None, "deposits_k": d.get("QBFDEP") if d else None,
                    "cost_k": d.get("COST") if d else None})
    return out


LENS = [
    ("Valuation", "Shiller CAPE peaked at 32.6 in September 1929.", "equity_gdp"),
    ("Fed tightening near a peak", "The New York Fed raised its discount rate to 6% in August 1929.", "fed"),
    ("Bank failures", "About 635 bank suspensions a year in 1921-29, with no deposit insurance.", "failures"),
    ("New-technology mania", "Radio and electrification; RCA lost more than 95% by 1932.", "ai"),
    ("Borrowed money", "Buyers could put down as little as 10% on margin.", None),
    ("Leverage in structures", "Investment trusts and utility holding-company pyramids stacked debt on debt.", "credit"),
    ("Share supply", "New investment trusts and stock issues flooded the market in 1928-29.", None),
    ("Tariffs", "Smoot-Hawley (June 1930) raised duties on more than 20,000 goods.", None),
    ("Safety nets", "Gold standard, no FDIC, no SEC; the money supply shrank after the crash.", None),
]
LENS_STATIC = {
    "Borrowed money": "Margin debt hit a record near $1.5 trillion in June 2026 (FINRA), but buyers must put down 50% (Regulation T).",
    "Share supply": "SpaceX ($75B, June 2026) and Anthropic ($81.3B, Nov 2026) set back-to-back IPO records.",
    "Tariffs": "2025 tariffs were the highest since the 1930s; the Supreme Court struck down the IEEPA tariffs on Feb 20, 2026.",
    "Safety nets": "FDIC (1933), SEC (1934), a Fed that lends in a crisis, a floating dollar and exchange circuit breakers.",
}


def quarter(s: str) -> str:
    d = C.day(s)
    return f"Q{(d.month - 1) // 3 + 1} {d.year}"


def lens_rows(series, markets, baskets, failures, eqgdp, today, fred_rows, shiller=None):
    rows = []
    cape = next(((r[0], r[2]) for r in reversed(shiller or []) if r[2] is not None), None)
    for theme, then, live in LENS:
        now, is_live = LENS_STATIC.get(theme), False
        if live == "equity_gdp" and (eqgdp or cape):
            parts = []
            if cape:
                pk = max(((r[2], r[0]) for r in shiller if r[2] is not None and r[0] < cape[0]), default=None)
                parts.append(f"Shiller CAPE is {cape[1]:.1f} ({MON[int(cape[0][5:7]) - 1]} {cape[0][:4]})"
                             + (f", against a record of {pk[0]:.1f} ({MON[int(pk[1][5:7]) - 1]} {pk[1][:4]})" if pk and pk[0] > cape[1]
                                else ", a record") + ".")
            if eqgdp:
                rank = ("the highest reading since the series began in 1951" if eqgdp["value"] >= eqgdp["max"]
                        else f"higher than {eqgdp['pct_since_1951']:.0f}% of readings since 1951")
                parts.append(f"US corporate equities are worth {eqgdp['value']:.0f}% of GDP, {rank} (Fed Z.1, {quarter(eqgdp['date'])}).")
            now = " ".join(parts)
            is_live = True
        elif live == "fed" and series.get("DFEDTARU", {}).get("value") is not None:
            ch = series["DFEDTARU"].get("chg_1y")
            mv = last_move(fred_rows.get("DFEDTARU") or [])
            now = (f"Fed funds target {fed_range(series)}"
                   + (f"; last move {'a hike' if mv[1] > 0 else 'a cut'} of {abs(mv[1]):.2f} point on {md(mv[0])}, {mv[0][:4]}" if mv else "")
                   + (f"; net change over 12 months {num(ch, 2, True)} point." if ch is not None else "."))
            is_live = True
        elif live == "failures":
            n = sum(1 for f in failures if f["closed"][:4] == str(today.year))
            now = f"{n} US bank failures in {today.year} (FDIC); deposits are insured up to $250,000."
            is_live = True
        elif live == "ai" and baskets.get("ai"):
            dd, pkd = C.drawdown(baskets["ai"])
            n_off = sum(1 for s in config.AI_WIDE if s in markets and (markets[s]["off_peak"] or 0) <= -30)
            n_all = sum(1 for s in config.AI_WIDE if s in markets)
            now = f"AI leaders basket is {abs(dd):.0f}% below its {pkd} peak; {n_off} of {n_all} AI names are 30% or more below their highs."
            is_live = True
        elif live == "credit" and series.get("BAMLH0A0HYM2", {}).get("value") is not None:
            hy = series["BAMLH0A0HYM2"]
            biz = markets.get("BIZD", {}).get("off_peak")
            now = (f"High-yield spread {hy['value']:.2f} pt ({hy['pct10']:.0f}th percentile of {pyears(hy)})"
                   + (f"; the BDC fund BIZD is {abs(biz):.0f}% below its peak." if biz is not None else "."))
            is_live = True
        rows.append({"theme": theme, "then": then, "now": now, "live": is_live})
    return rows


MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]


def md(s: str | None) -> str:
    if not s:
        return ""
    d = C.day(s)
    return f"{MON[d.month - 1]} {d.day}"


def mon(s: str | None) -> str:
    return MON[C.day(s).month - 1] if s else ""


def ordinal(v) -> str:
    n = int(round(v or 0))
    return f"{n}{'th' if 10 <= n % 100 <= 20 else {1: 'st', 2: 'nd', 3: 'rd'}.get(n % 10, 'th')}"


def num(v, dp=1, sign=False, unit=""):
    if v is None:
        return "n/a"
    s = f"{v:+,.{dp}f}" if sign else f"{v:,.{dp}f}"
    return s.replace("-", "−") + unit


def last_move(rows: list[list]) -> tuple[str, float] | None:
    for (d0, v0), (d1, v1) in zip(reversed(rows[:-1]), reversed(rows[1:])):
        if v1 != v0:
            return d1, v1 - v0
    return None


TILES = [
    ("fedrange", "Fed funds target"), ("PCEPILFE", "Core PCE inflation"), ("CPILFESL3", "Core CPI, 3-mo annualized"),
    ("PAYEMS", "Payrolls, last month"), ("UNRATE", "Unemployment rate"), ("^TNX", "10-year Treasury yield"),
    ("BAMLH0A0HYM2", "High-yield spread"), ("^VIX", "VIX"), ("^GSPC", "S&P 500"), ("^IXIC", "Nasdaq Composite"), ("^SOX", "Chip index (SOX)"),
    ("BZ=F", "Brent crude"), ("DX-Y.NYB", "Dollar index"), ("BTC-USD", "Bitcoin"), ("failures", "US bank failures this year"), ("tone", "Headline tone, 24 hours"),
]


def tiles(series, markets, failures, tone, today, fred_rows, vol):
    """Key figures for the top of the page, pre-formatted so every screen and report says the same thing."""
    out = []
    for key, label in TILES:
        t = {"key": key, "label": label}
        if key == "fedrange":
            s = series.get("DFEDTARU") or {}
            mv = last_move(fred_rows.get("DFEDTARU") or [])
            t.update(value=fed_range(series) or "n/a", date=s.get("date"), src="FRED", url=s.get("url"),
                     sub=(f"Last move {num(mv[1], 2, True)} pt, effective {md(mv[0])}, {mv[0][:4]}" if mv else None))
        elif key == "CPILFESL3":
            s = series.get("CPILFESL") or {}
            sub = f"6-month {num(s.get('ann6'), 1, unit='%')}"
            if s.get("date") and s.get("value") is None:
                b = C.shift_months(C.day(s["date"]), 12)
                sub += f"; 12-month rate n/a (no {MON[b.month - 1]} {b.year} index)"
            elif s.get("value") is not None:
                sub += f"; 12-month {num(s['value'], 1, unit='%')}"
            t.update(value=num(s.get("ann3"), 1, unit="%"), date=s.get("date"), period=mon(s.get("date")), src="FRED", url=s.get("url"), sub=sub)
        elif key in series:
            s = series[key]
            if s.get("missing"):
                continue
            if key == "PAYEMS":
                t.update(value=num(s.get("value"), 0, True, "k"), sub=f"3-month average {num(s.get('avg3'), 0, True, 'k')}")
            elif s["kind"] == "index":
                t.update(value=num(s.get("value"), 1, unit="%"), sub=(f"{mon(s.get('prev_date'))}: {num(s.get('prev'), 1, unit='%')}"
                                                                      if s.get("prev") is not None else s.get("value_note")))
            elif s["freq"] in ("M", "Q"):
                t.update(value=num(s.get("value"), 1, unit="%"), sub=f"{num(s.get('chg'), 1, True, ' pt')} vs {mon(s.get('prev_date'))}")
            else:
                t.update(value=num(s.get("value"), 2, unit=" pt" if s["unit"] == "pt" else "%"),
                         sub=f"{num(s.get('chg'), 2, True, ' pt')} since {md(s.get('prev_date'))}; {ordinal(s.get('pct10'))} percentile of {pyears(s)}")
            t.update(date=s.get("date"), period=mon(s.get("date")) if s["freq"] in ("M", "Q") else None, src="FRED",
                     url=s.get("url"), stale=s.get("stale"))
        elif key in markets:
            m = markets[key]
            t.update(date=m["date"], src="Yahoo Finance", url=f"https://finance.yahoo.com/quote/{key}")
            if key == "^TNX":
                bp = None if m.get("prev") is None else (m["price"] - m["prev"]) * 100
                y1 = None if m.get("y1") is None else m["price"] - m["price"] / (1 + m["y1"] / 100)
                t.update(value=num(m["price"], 2, unit="%"), sub=f"{num(bp, 1, True, ' bp')} today; {num(y1, 2, True, ' pt')} in a year")
            elif key == "^VIX":
                v = (vol or {}).get("VIX") or {}
                t.update(value=num(m["price"], 1), sub=f"{num(m['day'], 1, True, '%')} today; {ordinal(v.get('pct10'))} percentile of 10 years")
            else:
                cur = "$" if key in ("BZ=F", "BTC-USD") else ""
                t.update(value=cur + num(m["price"], 2 if m["price"] < 1000 else 0),
                         sub=f"{num(m['day'], 1, True, '%')} today; {num(m['off_peak'], 0, unit='%')} from {md(m['peak_date'])}, {m['peak_date'][:4]} peak")
        elif key == "failures":
            yr = [f for f in failures if f["closed"][:4] == str(today.year)]
            t.update(value=str(len(yr)), src="FDIC", url="https://www.fdic.gov/bank-failures/failed-bank-list",
                     sub=(f"Latest: {yr[0]['bank'].split(',')[0]}, {md(yr[0]['closed'])}" if yr else "None this year"))
        elif key == "tone":
            t.update(value=num(tone.get("net"), 0, True), src="News feeds",
                     sub=f"{tone.get('neg_share') or 0:.0f}% of {tone.get('headlines', 0):,} headlines lean negative, {tone.get('pos_share') or 0:.0f}% positive")
        else:
            continue
        out.append(t)
    return out


# ---------------------------------------------------------------- history: snapshots and new releases

def snapshot(cache: Cache, now: dt.datetime, series, markets, score) -> dict:
    snap = {"t": iso(now),
            "fred": {k: [s["date"], s.get("value")] for k, s in series.items() if not s.get("missing")},
            "mkt": {k: [m["date"], m["price"]] for k, m in markets.items()},
            "score": {p["key"]: p["score"] for p in score["pillars"]}, "overall": score["overall"]}
    cache.save(f"snapshots/{now:%Y%m%d%H}", snap)
    for p in (cache.root / "snapshots").glob("*.json"):
        try:
            if (now - dt.datetime.strptime(p.stem, "%Y%m%d%H").replace(tzinfo=dt.timezone.utc)).days > 12:
                p.unlink()
        except ValueError:
            continue
    return snap


def snapshot_near(cache: Cache, target: dt.datetime, max_gap_h: float = 8) -> dict | None:
    best, gap = None, None
    for p in (cache.root / "snapshots").glob("*.json"):
        try:
            t = dt.datetime.strptime(p.stem, "%Y%m%d%H").replace(tzinfo=dt.timezone.utc)
        except ValueError:
            continue
        g = abs((t - target).total_seconds()) / 3600
        if gap is None or g < gap:
            best, gap = p, g
    if best is None or gap > max_gap_h:
        return None
    return json.loads(best.read_text(encoding="utf-8"))


def new_releases(cache: Cache, now: dt.datetime, series: dict) -> list[dict]:
    st = cache.load("state/lastdates") or {}
    first_run = not st
    out = []
    for sid, s in series.items():
        if s.get("missing"):
            continue
        prev = st.get(sid)
        if prev is None or prev["date"] != s["date"]:
            st[sid] = {"date": s["date"], "seen": None if first_run or prev is None else iso(now)}
        seen = parse_iso(st[sid]["seen"])
        if seen and (now - seen).total_seconds() <= 25 * 3600:
            out.append({"id": sid, "name": s["name"], "date": s["date"], "seen": st[sid]["seen"], "value": s.get("value"),
                        "prev": s.get("prev"), "kind": s["kind"], "unit": s["unit"], "dp": s["dp"]})
    cache.save("state/lastdates", st)
    out.sort(key=lambda x: x["seen"], reverse=True)
    return out


def changes_24h(prev: dict | None, series, markets, score) -> dict:
    if not prev:
        return {"available": False}
    moves = []
    for k, m in markets.items():
        p = prev["mkt"].get(k)
        if p and p[1]:
            moves.append({"sym": k, "name": m["name"], "group": m["group"], "chg": _r((m["price"] / p[1] - 1) * 100), "price": m["price"]})
    moves.sort(key=lambda x: abs(x["chg"] or 0), reverse=True)
    pill = []
    for p in score["pillars"]:
        before = prev["score"].get(p["key"])
        if before is not None and p["score"] is not None and p["score"] != before:
            pill.append({"key": p["key"], "title": p["title"], "from": before, "to": p["score"]})
    return {"available": True, "since": prev["t"], "markets": moves[:12], "pillars": pill,
            "overall_from": prev.get("overall"), "overall_to": score["overall"]}


# ---------------------------------------------------------------- news archive

def archive_news(cache: Cache, items: list[dict], now: dt.datetime, days: int = 8) -> list[dict]:
    arc = cache.load("news/archive") or {"items": []}
    before = arc["items"]
    kept, seen = [], set()
    for it in arc["items"] + [dict(i) for i in items if i.get("time")]:
        it["outlet"] = newsproc.outlet_name(it["outlet"])  # one spelling per outlet, old entries included
        if (it["outlet"], it["title"]) not in seen:
            kept.append({k: it[k] for k in ("title", "link", "time", "outlet", "kind", "feed")})
            seen.add((it["outlet"], it["title"]))
    arc["items"] = kept
    cutoff = iso(now - dt.timedelta(days=days))
    arc["items"] = [a for a in arc["items"] if a["time"] >= cutoff]
    if arc["items"] != before:  # most quick refreshes bring no new headline
        cache.save("news/archive", arc)
    return arc["items"]


# ---------------------------------------------------------------- writing files

SLOW_EVERY = 15  # minutes: the odds and the long lens rest on monthly history, so they are recomputed at most this often


def fingerprint(text: str) -> str:
    return hashlib.sha1(text.encode("utf-8")).hexdigest()[:12]


def write_json(out: Path, name: str, obj, prev_stamps: dict) -> tuple[str, int, bool]:
    """Write out/name.json unless its content is unchanged apart from a top-level "built" time.
    Returns (fingerprint, size in bytes, written)."""
    p = out / f"{name}.json"
    obj = dict(obj)
    built = obj.pop("built", None)
    body = json.dumps(obj, separators=(",", ":"), ensure_ascii=False, allow_nan=False, default=str)
    stamp = fingerprint(body)
    if prev_stamps.get(name) == stamp and p.exists():
        return stamp, p.stat().st_size, False
    text = body if built is None else '{"built":' + json.dumps(built) + ("," + body[1:] if body != "{}" else "}")
    tmp = p.with_suffix(".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, p)
    return stamp, p.stat().st_size, True


def reusable(out: Path, name: str, prev: dict, now: dt.datetime, need: str) -> dict | None:
    """The last odds.json or lens.json, when it was made by this version less than SLOW_EVERY minutes ago today (ET)."""
    p = out / f"{name}.json"
    if prev.get("version") != __version__ or not (prev.get("files") or {}).get(name) or not p.exists():
        return None
    try:
        d = json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    t = parse_iso(d.get("built"))
    if not t or need not in d or to_et(t).date() != to_et(now).date():
        return None
    return d if 0 <= (now - t).total_seconds() < SLOW_EVERY * 60 else None


# ---------------------------------------------------------------- main build

def build(out_dir: str, cache_dir: str, sec_contact: str | None = None, force: bool = False, log=print,
          pace_min: float | None = None, runner: str = "manual", next_min: float | None = None) -> dict:
    """pace_min: minutes between builds at this time of day (None means 15): live prices, yields and news are
    kept a little less than that. next_min: minutes until the next build is expected (pages use it to tell late
    data from data that is not yet due). runner: program, cloud or manual."""
    t0 = time.time()
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    cache, health = Cache(cache_dir), Health()
    now = utcnow()
    today = to_et(now).date()
    every = float(pace_min) if pace_min else 15.0
    try:
        prev = json.loads((out / "version.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        prev = {}

    with ThreadPoolExecutor(max_workers=8) as ex:
        jobs = {
            "fred": ex.submit(sources.load_fred, cache, health, force),
            "yahoo": ex.submit(sources.load_yahoo, cache, health, force, pace.live_ttl(every)),
            "cboe": ex.submit(sources.load_cboe, cache, health, force),
            "nyfed": ex.submit(sources.load_nyfed, cache, health, force),
            "treasury": ex.submit(sources.load_treasury, cache, health, force),
            "fdic": ex.submit(sources.load_fdic, cache, health, force),
            "cftc": ex.submit(sources.load_cftc, cache, health, force),
            "fomc": ex.submit(sources.load_fomc, cache, health, force),
            "bea": ex.submit(sources.load_bea, cache, health, force),
            "feeds": ex.submit(sources.load_feeds, cache, health, force, pace.news_ttl(every)),
            "sec": ex.submit(sources.load_sec, cache, health, sec_contact, force),
            "history": ex.submit(sources.load_history, cache, health, force),
            "fedcal": ex.submit(sources.load_fedcal, cache, health, force),
            "auctions": ex.submit(yields.load_auctions, cache, health, force),
        }
        R = {}
        for k, f in jobs.items():
            try:
                R[k] = f.result()
            except Exception as e:  # noqa: BLE001 - one broken source must not stop the build
                health.record(k, False, 0, f"crashed: {type(e).__name__}: {e}")
                R[k] = None
    with ThreadPoolExecutor(max_workers=2) as ex:  # both need results from above; they run side by side
        fy = ex.submit(yields.load, cache, health, (R["treasury"] or {}).get("curve") or [], force, pace.live_ttl(every),
                       pace.slow_ttl(every))
        fi = ex.submit(indexes.load, cache, health, (R["history"] or {}).get("shiller"), force, pace.live_ttl(every),
                       pace.slow_ttl(every))
        try:
            ylds = fy.result()
        except Exception as e:  # noqa: BLE001 - the yields page is optional; the rest of the build goes on
            health.record("Yahoo Finance (Treasury yields)", False, 0, f"crashed: {type(e).__name__}: {e}")
            ylds = None
        try:
            idx = fi.result()
        except Exception as e:  # noqa: BLE001 - the indices page is optional too
            health.record("Yahoo Finance (index history)", False, 0, f"crashed: {type(e).__name__}: {e}")
            idx = None
    log(f"fetched in {time.time() - t0:.1f}s")

    fred_rows, fred_stale = R["fred"] or ({}, {})
    series = {}
    for s in config.FRED:
        rows = fred_rows.get(s.id)
        if rows:
            series[s.id] = C.fred_stats(s, rows, today, fred_stale.get(s.id, False))
        else:
            series[s.id] = {"id": s.id, "name": s.name, "page": s.page, "kind": s.kind, "unit": s.unit, "dp": s.dp,
                            "missing": True, "stale": True, "url": f"https://fred.stlouisfed.org/series/{s.id}"}
    yahoo, _ = R["yahoo"] or ({}, True)
    groups = {s: g for s, _, g in config.MARKETS}
    markets = {}
    for sym, rec in yahoo.items():
        try:
            m = C.market_stats(sym, rec, groups.get(sym, "other"))
        except (ValueError, KeyError, ZeroDivisionError, TypeError, OSError) as e:
            health.check(f"{sym} price math", False, f"{type(e).__name__}: {e}")
            m = None
        if m:
            markets[sym] = m
    baskets = {"ai": C.basket(markets, config.AI_BASKET), "memory": C.basket(markets, config.MEMORY),
               "privcredit": C.basket(markets, config.PRIVATE_CREDIT)}
    cboe = R["cboe"] or {}
    fdic = R["fdic"] or {}
    failures = failures_table(fdic, today)
    sec = filings.analyze(R["sec"] or {}, today)
    validate(series, markets, cboe, R["nyfed"], R["treasury"], health, today)

    score = scoreboard.score_all(fred_rows, markets, cboe, baskets, (fdic or {}).get("list") or [],
                                 {"enabled": sec["enabled"], "late": sec["late"]}, today)

    odds_data = None if force else reusable(out, "odds", prev, now, "first_day")
    odds_new = odds_data is None
    if odds_new:
        try:
            odds_data = odds.compute(R["history"], markets.get("^GSPC"), fred_rows, today, iso(now), markets.get("^IXIC"))
        except (ValueError, KeyError, ZeroDivisionError, TypeError, IndexError) as e:
            health.check("Odds from history", False, f"{type(e).__name__}: {e}")
            odds_data = None
    if odds_data:
        health.check("Odds: S&P 500 history since 1928", odds_data["first_day"] <= "1928-01-31" and odds_data["k"] >= 20,
                     f"daily closes {odds_data['first_day']} to {odds_data['last_day']}; "
                     f"{odds_data['pool']['months']} month-ends compared; {odds_data['k']} matches")
    elif R.get("history") is not None:
        health.check("Odds from history", False, "not enough history to compare")

    lens_data = None if force else reusable(out, "lens", prev, now, "first_month")
    lens_new = lens_data is None
    if lens_new:
        try:
            lens_data = lens.compute(R["history"], markets.get("^GSPC"), fred_rows, today, iso(now))
        except (ValueError, KeyError, ZeroDivisionError, TypeError, IndexError) as e:
            health.check("Long lens", False, f"{type(e).__name__}: {e}")
            lens_data = None
    if lens_data:
        health.check("Long lens: monthly history since 1871", lens_data["first_month"] <= "1871-12" and lens_data["k"] >= 3,
                     f"{lens_data['pool']['months']} months compared; closest match {lens_data['matches'][0]['label']}")

    items, feed_status = R["feeds"] or ([], {})
    arc = archive_news(cache, items, now)
    clusters = newsproc.cluster(arc, now, 48)
    tone24 = newsproc.tone_index(arc, now, 24)
    tone_days = []
    for k in range(7, -1, -1):
        end = now - dt.timedelta(days=k)
        ti = newsproc.tone_index(arc, end, 24)
        tone_days.append({"date": to_et(end).date().isoformat(), **ti})

    earn_rows = earnings.plan(today, R["sec"] or {})
    auctions = R["auctions"] or {"upcoming": [], "recent": []}
    cal = events.build_calendar(R["fomc"] or [], R["bea"] or [], today, fedcal=R["fedcal"] or [], auctions=auctions, earn_rows=earn_rows)
    # the Calendar section's month, week and year views: from January 1 this year to the end of next year
    cal_from, cal_to = dt.date(today.year, 1, 1), dt.date(today.year + 1, 12, 31)
    cal_year = {"built": iso(now), "from": cal_from.isoformat(), "to": cal_to.isoformat(),
                "events": events.build_calendar(R["fomc"] or [], R["bea"] or [], today, past_days=(today - cal_from).days,
                                                ahead_days=(cal_to - today).days, fedcal=R["fedcal"] or [], auctions=auctions,
                                                earn_rows=earn_rows, later_earnings=True)}
    for c in (ylds or {}).get("checks", []) + (idx or {}).get("checks", []):
        health.check(c["name"], c["ok"], c["detail"])
    if ylds:
        ylds["auctions"] = {"upcoming": auctions["upcoming"], "recent": auctions["recent"][:16]}
    eqgdp = equity_gdp(fred_rows)
    cftc = cftc_summary(R["cftc"])
    prev24 = snapshot_near(cache, now - dt.timedelta(hours=24))
    prev7d = snapshot_near(cache, now - dt.timedelta(days=7), max_gap_h=30)
    releases = new_releases(cache, now, series)
    snap = snapshot(cache, now, series, markets, score)

    vol = {}
    for k, rows in cboe.items():
        if rows:
            vol[k] = {"value": rows[-1][1], "date": rows[-1][0], "pct10": C.percentile(rows), "chg": _r(rows[-1][1] - rows[-2][1]) if len(rows) > 1 else None}
    if cboe.get("VIX") and cboe.get("VIX3M") and cboe["VIX"][-1][0] == cboe["VIX3M"][-1][0]:
        vol["ratio"] = {"value": _r(cboe["VIX"][-1][1] / cboe["VIX3M"][-1][1], 3), "date": cboe["VIX"][-1][0]}
    breadth_v = scoreboard.View(fred_rows, markets, cboe, baskets, [], {}, today).breadth200()

    curve = (R["treasury"] or {}).get("curve") or []
    curves = []
    if curve:
        last = curve[-1]
        for label, days in (("Today", 0), ("1 month ago", 30), ("1 year ago", 365)):
            target = (C.day(last["date"]) - dt.timedelta(days=days)).isoformat()
            row = next((c for c in reversed(curve) if c["date"] <= target), None)
            if row:
                curves.append({"label": label, "date": row["date"], "y": row["y"]})
    fiscal = (R["treasury"] or {}).get("fiscal") or {}

    latest = {
        "meta": {"version": __version__, "built": iso(now), "built_et": to_et(now).strftime("%Y-%m-%d %H:%M"),
                 "et_offset": to_et(now).utcoffset().total_seconds() / 3600, "today_et": today.isoformat(),
                 "pages_url": config.PAGES_URL, "repo_url": config.REPO_URL, "seconds": round(time.time() - t0, 1),
                 "pace_min": every, "next_min": float(next_min) if next_min else every, "runner": runner,
                 "phase": pace.phase(now)},
        "tiles": tiles(series, markets, failures, tone24, today, fred_rows, vol),
        "score": score,
        "series": {k: _public(v) for k, v in series.items()},
        "fed_range": fed_range(series),
        "markets": {k: _public(v) for k, v in markets.items()},
        "baskets": {k: {"dd": C.drawdown(v)[0], "peak": C.drawdown(v)[1], "last": v[-1][1] if v else None} for k, v in baskets.items()},
        "vol": vol, "breadth200": _r(breadth_v, 1),
        "cftc": [{k: v for k, v in c.items() if not k.endswith("_rows")} for c in cftc],
        "curves": curves,
        "fiscal": {"debt": fiscal.get("debt", [[None, None]])[0] if fiscal.get("debt") else None,
                   "avg_rate": fiscal.get("avg_rate", [[None, None]])[0] if fiscal.get("avg_rate") else None},
        "equity_gdp": {k: v for k, v in (eqgdp or {}).items() if k != "rows"} or None,
        "failures": failures,
        "filings": sec,
        "calendar": cal,
        "earnings": earn_rows,
        "credit_hist": credit.outlook(((R["history"] or {}).get("fred")) or {}),
        "yields_live": {k: {"name": v["name"], **{x: v["q"].get(x) for x in ("last", "chg_bp", "session", "time", "high_since", "low_since")}}
                        for k, v in ((ylds or {}).get("tenors") or {}).items() if v.get("q")},
        "lens": lens_rows(series, markets, baskets, failures, eqgdp, today, fred_rows, (R["history"] or {}).get("shiller")),
        "releases_25h": releases,
        "changes_24h": changes_24h(prev24, series, markets, score),
        "changes_7d": changes_24h(prev7d, series, markets, score),
        "tone": {"now": tone24, "days": tone_days},
        "top_stories": [{k: v for k, v in c.items() if k != "items"} | {"items": c["items"][:4]} for c in clusters[:8]],
        "health": health.summary() | {"feeds": feed_status},
    }
    charts_macro = {"fred": {}, "cboe": {k: C.thin(C.window(v, v[-1][0], 10), 520) for k, v in cboe.items() if v},
                    "equity_gdp": (eqgdp or {}).get("rows", []),
                    "cftc": {c["code"]: {"lev": c["lev_rows"], "am": c["am_rows"]} for c in cftc},
                    "debt": [r for r in fiscal.get("debt", [])[::-1]][-300:],
                    "credit_long": {k: credit.chart_rows(((R["history"] or {}).get("fred")) or {}, k) for k in credit.SERIES}}
    for k, s in series.items():
        h = s.get("_hist")
        if not h:
            continue
        sc = config.FRED_BY_ID[k].scale if s.get("display") == "level" else 1
        w = C.window(h, h[-1][0], 10) if s["freq"] in ("D", "W") else C.window(h, h[-1][0], 25 if k in ("GDP", "NCBEILQ027S") else 10)
        charts_macro["fred"][k] = [[d, float(f"{v * sc:.5g}")] for d, v in C.thin(w, 520)]
    charts_markets = {"m": {k: [[d, float(f"{c:.6g}")] for d, c in C.thin(m["_series"], 260)] for k, m in markets.items()},
                      "baskets": {k: C.thin(v, 260) for k, v in baskets.items()}}
    news = {"built": iso(now), "clusters": clusters[:150], "tone": {"now": tone24, "days": tone_days},
            "outlets": sorted({it["outlet"] for it in arc}), "headlines_48h": sum(c["n_items"] for c in clusters)}

    prev_stamps = (prev.get("files") or {}) if prev.get("version") == __version__ else {}
    stamps, sizes, written = {}, {}, []
    parts = {"charts_macro": charts_macro, "charts_markets": charts_markets, "news": news,
             "odds": odds_data or {"available": False, "built": iso(now)},
             "yields": ylds or {"available": False, "built": iso(now)},
             "indexes": idx if idx and idx.get("indexes") else {"available": False, "built": iso(now)},
             "lens": lens_data or {"available": False, "built": iso(now)}, "calendar": cal_year}
    for name, obj in parts.items():
        if name in ("odds", "lens") and not (odds_new if name == "odds" else lens_new):
            stamps[name], sizes[name] = prev_stamps[name], (out / f"{name}.json").stat().st_size  # reused as it is
            continue
        stamps[name], sizes[name], w = write_json(out, name, obj, prev_stamps)
        if w:
            written.append(name)
    latest["meta"]["files"] = stamps  # pages fetch each file by its fingerprint, so an unchanged one is not fetched again
    latest["meta"]["seconds"] = round(time.time() - t0, 1)
    _, sizes["latest"], _ = write_json(out, "latest", latest, {})
    _, sizes["version"], _ = write_json(out, "version", {"version": __version__, "built": iso(now), "files": stamps}, {})
    summary = {"built": iso(now), "seconds": round(time.time() - t0, 1), "sizes": sizes, "written": ["latest"] + written,
               "pace_min": every,
               "sources_ok": latest["health"]["ok"], "sources_failed": latest["health"]["failed"],
               "sources_down": {r["source"]: r["detail"] for r in latest["health"]["sources"] if not r["ok"]},
               "checks_failed": [c for c in latest["health"]["checks"] if not c["ok"]],
               "series": sum(1 for s in series.values() if not s.get("missing")), "markets": len(markets),
               "clusters": len(clusters), "headlines": len(arc), "snapshot_hours": len(list((cache.root / "snapshots").glob("*.json")))}
    log(json.dumps(summary, indent=1, default=str))
    return summary


def main(argv=None):
    ap = argparse.ArgumentParser(description="Build Market Truths data files")
    ap.add_argument("--out", default="site/data")
    ap.add_argument("--cache", default="cache")
    ap.add_argument("--force", action="store_true", help="ignore cache freshness")
    ap.add_argument("--pace", default=None, help="minutes until the next build, or 'cloud' for the GitHub schedule")
    args = ap.parse_args(argv)
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    contact = os.environ.get("MT_SEC_CONTACT") or None
    now = utcnow()
    if args.pace == "cloud":
        every, nxt, runner = pace.cloud_every(now), pace.cloud_next(now), "cloud"
    else:
        every, runner = (float(args.pace) if args.pace else None), "manual"
        nxt = every
    summary = build(args.out, args.cache, contact, args.force, pace_min=every, runner=runner, next_min=nxt)
    return 0 if summary["series"] and summary["markets"] else 1


if __name__ == "__main__":
    sys.exit(main())
