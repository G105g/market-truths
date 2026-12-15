"""Week in Review: a weekly report built from the same data files and fixed rules as the app. No AI writes it.

    python -m engine.weekly --data site/data --cache cache --out reports            # the week's final report
    python -m engine.weekly --data site/data --cache cache --out reports --rolling  # the latest one, rebuilt daily

Writes reports/<last-day>.html (one self-contained page, no scripts), reports/<last-day>.pdf when a
Chromium browser (Chrome or Edge) is available, and updates reports/index.json for the Reports page.
With --rolling it writes reports/latest.html and .pdf (the seven days to today; on a weekend, the full week
just ended, which is also kept as that week's final report).
Facts only: what moved, what was released, what happened and what is scheduled. No forecasts, no odds and
no bull or bear case. Every sentence is a fixed template filled in with numbers from the data files.
"""
from __future__ import annotations

import argparse
import contextlib
import datetime as dt
import html
import json
import logging
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from . import __version__, newsproc
from .util import Cache, iso, parse_iso, to_et, utcnow

log = logging.getLogger(__name__)

MINUS = "\u2212"
MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
          "November", "December"]
MON3 = [m[:3] for m in MONTHS]
DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
CURRENCY = {"USD": "$", "KRW": "\u20a9", "JPY": "\u00a5", "EUR": "\u20ac", "GBP": "\u00a3", "HKD": "HK$"}

KEY_MARKETS = ["^GSPC", "^IXIC", "^DJI", "^RUT", "^SOX", "^VIX", "^TNX", "^TYX", "BZ=F", "GC=F", "DX-Y.NYB",
               "BTC-USD", "HYG", "KRE", "BIZD", "^KS11", "^N225"]
MOVER_GROUPS = {"ai", "memory", "privcredit", "banks", "credit", "sector"}


# ---------------------------------------------------------------- formatting

def esc(x) -> str:
    return html.escape(str(x), quote=True)


def num(x, dp: int = 2) -> str:
    if x is None:
        return "n/a"
    return f"{x:,.{dp}f}".replace("-", MINUS)


def signed(x, dp: int = 1, suffix: str = "") -> str:
    """+1.2, \u22123.4 or 0.0: a value that rounds to zero gets no sign."""
    if x is None:
        return "n/a"
    if round(x, dp) == 0:
        return f"{0:.{dp}f}{suffix}"
    return f"{x:+,.{dp}f}{suffix}".replace("-", MINUS)


def pct(x, dp: int = 1, sign: bool = True) -> str:
    if x is None:
        return "n/a"
    return signed(x, dp, "%") if sign else f"{x:,.{dp}f}%".replace("-", MINUS)


def chg(x, text: str | None = None, dp: int = 1) -> str:
    """A change with an arrow and a sign, so direction never depends on color alone."""
    if x is None:
        return '<span class="muted">n/a</span>'
    r = round(x, dp)
    cls, arrow = ("up", "\u25b2") if r > 0 else ("down", "\u25bc") if r < 0 else ("", "\u2013")
    return f'<span class="{cls}">{arrow} {esc(text if text is not None else pct(x, dp))}</span>'


def mdy(d: dt.date | str | None, year: bool = True) -> str:
    if not d:
        return "n/a"
    if isinstance(d, str):
        d = dt.date.fromisoformat(d[:10])
    return f"{MON3[d.month - 1]} {d.day}, {d.year}" if year else f"{MON3[d.month - 1]} {d.day}"


def span_label(a: dt.date, b: dt.date) -> str:
    if a.year != b.year:
        return f"{MONTHS[a.month - 1]} {a.day}, {a.year}\u2013{MONTHS[b.month - 1]} {b.day}, {b.year}"
    if a.month != b.month:
        return f"{MONTHS[a.month - 1]} {a.day}\u2013{MONTHS[b.month - 1]} {b.day}, {b.year}"
    return f"{MONTHS[a.month - 1]} {a.day}\u2013{b.day}, {b.year}"


def when_et(t: dt.datetime) -> str:
    e = to_et(t)
    h = e.hour % 12 or 12
    return f"{DAYS[e.weekday()]}, {MONTHS[e.month - 1]} {e.day}, {e.year}, {h}:{e.minute:02d} {'a.m.' if e.hour < 12 else 'p.m.'} ET"


def price_text(m: dict) -> str:
    p = m.get("price")
    if p is None:
        return "n/a"
    if m.get("group") == "rate":
        return f"{p:.2f}%"
    if m.get("sym", "").endswith("=X"):
        return num(p, 4)
    dp = 0 if p >= 10000 else 2
    sym = "" if m.get("type") == "INDEX" else CURRENCY.get(m.get("currency") or "", "")
    return sym + num(p, dp)


def week_change(m: dict) -> str:
    """Weekly move; yields are shown in basis points rather than as a percent of the yield."""
    w1 = m.get("w1")
    if w1 is None:
        return chg(None)
    if m.get("group") == "rate" and m.get("price"):
        before = m["price"] / (1 + w1 / 100)
        bp = (m["price"] - before) * 100
        return chg(bp, signed(bp, 0, " bp"), dp=0)
    return chg(w1)


# ---------------------------------------------------------------- the week a report covers

def period(today: dt.date) -> tuple[dt.date, dt.date]:
    """Monday to Friday of the week that just ended when run on a weekend; otherwise the seven days to today."""
    wd = today.weekday()
    if wd >= 5:
        end = today - dt.timedelta(days=wd - 4)
        return end - dt.timedelta(days=4), end
    return today - dt.timedelta(days=6), today


def nearest_snapshot(cache: Cache | None, target: dt.datetime, max_gap_h: float = 36) -> dict | None:
    if cache is None:
        return None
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
    try:
        return json.loads(best.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def week_stories(cache: Cache | None, news: dict, start_utc: dt.datetime, now: dt.datetime, n: int = 10) -> list[dict]:
    """Stories covered by the most outlets during the week, from the engine's 8-day headline archive."""
    clusters = []
    arc = cache.load("news/archive") if cache else None
    if arc and arc.get("items"):
        hours = max(24.0, (now - start_utc).total_seconds() / 3600)
        clusters = newsproc.cluster(arc["items"], now, hours)
    if not clusters:  # no archive: use the 48-hour stories the app shows
        clusters = [c for c in news.get("clusters", []) if (parse_iso(c.get("last")) or now) >= start_utc]
    clusters.sort(key=lambda c: (-c["n_outlets"], -c["n_items"], c["title"]))
    return clusters[:n]


# ---------------------------------------------------------------- page parts

CSS = """
:root { --ink: #16181d; --ink-2: #5b6170; --line: #dfe2e8; --soft: #f4f5f7; --brand: #0b1f4b; --up: #006c10; --down: #b3261e;
  --link: #1a5fb4; color-scheme: light; }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; background: #fff; color: var(--ink); font: 14px/1.5 "Segoe UI", system-ui, -apple-system, Roboto, Helvetica, Arial, sans-serif; }
a { color: var(--link); }
.wrap { max-width: 880px; margin: 0 auto; padding: 0 20px 40px; }
header.mast { background: var(--brand); color: #fff; padding: 22px 0 20px; margin-bottom: 22px; }
header.mast .wrap { padding-bottom: 0; }
.kicker { font-size: 12px; letter-spacing: .08em; text-transform: uppercase; opacity: .8; font-weight: 700; }
h1 { font-size: 28px; line-height: 1.2; margin: 6px 0 8px; }
.dek { font-size: 13px; opacity: .85; margin: 0; }
h2 { font-size: 18px; margin: 28px 0 8px; padding-top: 14px; border-top: 2px solid var(--ink); break-after: avoid; }
h3 { font-size: 14px; margin: 16px 0 6px; }
p { margin: 0 0 10px; }
ul.summary { margin: 0; padding-left: 18px; }
ul.summary li { margin: 0 0 6px; }
.tiles { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin: 14px 0 4px; }
.tile { border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; break-inside: avoid; }
.tile .l { font-size: 12px; color: var(--ink-2); }
.tile .v { font-size: 20px; font-weight: 700; margin: 2px 0; font-variant-numeric: tabular-nums; }
.tile .s { font-size: 12px; }
table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; margin: 6px 0 4px; }
th, td { padding: 5px 8px; border-bottom: 1px solid var(--line); text-align: right; vertical-align: top; }
th { font-size: 12px; color: var(--ink-2); font-weight: 600; border-bottom: 1px solid var(--ink-2); }
th:first-child, td:first-child { text-align: left; padding-left: 0; }
td.l, th.l { text-align: left; }
tr { break-inside: avoid; }
.muted { color: var(--ink-2); }
.small { font-size: 12px; }
.up { color: var(--up); white-space: nowrap; }
.down { color: var(--down); white-space: nowrap; }
.two { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; }
ol.stories { margin: 0; padding-left: 20px; } ol.stories li { margin-bottom: 7px; }
.note { background: var(--soft); border-radius: 8px; padding: 10px 12px; font-size: 12px; color: var(--ink-2); margin-top: 18px; }
footer { margin-top: 28px; font-size: 12px; color: var(--ink-2); border-top: 1px solid var(--line); padding-top: 10px; }
@media (max-width: 640px) { .tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); } .two { grid-template-columns: 1fr; }
  h1 { font-size: 23px; } th, td { padding: 5px 5px; } .hide-sm { display: none; } }
@page { size: Letter; margin: 12mm 11mm; }
@media print { header.mast { margin-bottom: 14px; } .wrap { max-width: none; padding: 0 2mm; } h2 { margin-top: 18px; } a { text-decoration: none; } }
"""


def reading(v, s: dict) -> str:
    """An official figure in its own units, e.g. 3.3% from a year earlier, -6k from the month before, $6.54T."""
    if v is None:
        return "n/a"
    u, dp = s.get("unit") or "", s.get("dp", 1)
    if s.get("display") == "yoy":
        return f"{num(v, 1)}% from a year earlier"
    if s.get("display") == "change":
        return f"{signed(v, 0)}{u} from the month before"
    if u.startswith("$"):
        return f"${num(v, dp)}{u[1:]}"
    return f"{num(v, dp)}{'' if u in ('', '%', 'k', 'M') else ' '}{u}"


def obs_label(d: str, freq: str | None) -> str:
    """The period an official figure covers: Nov 2026, Q3 2026, or the week ending a day."""
    x = dt.date.fromisoformat(d)
    if freq == "M":
        return f"{MON3[x.month - 1]} {x.year}"
    if freq == "Q":
        return f"Q{(x.month - 1) // 3 + 1} {x.year}"
    if freq == "W":
        return f"week of {mdy(x, False)}"
    return mdy(x)


def released(cache: Cache | None, L: dict, start_utc: dt.datetime, now: dt.datetime) -> list[dict]:
    """Official weekly, monthly and quarterly figures that first appeared during the period. The engine notes the
    time each series shows a new date (cache state/lastdates); daily series are left out."""
    st = (cache.load("state/lastdates") if cache else None) or {}
    S = L.get("series") or {}
    out = []
    for sid, x in st.items():
        seen, s = parse_iso((x or {}).get("seen")), S.get(sid)
        if seen and s and not s.get("missing") and s.get("freq") in ("W", "M", "Q") and start_utc <= seen <= now:
            out.append({**s, "seen": seen})
    out.sort(key=lambda s: (s["seen"], s["name"]))
    return out


def table(head: list[str], rows: list[list[str]], left: int = 1, hide: set[int] | None = None) -> str:
    hide = hide or set()
    cls = lambda i: " ".join(x for x in ("l" if i < left else "", "hide-sm" if i in hide else "") if x)  # noqa: E731
    th = "".join(f'<th class="{cls(i)}" scope="col">{h}</th>' for i, h in enumerate(head))
    trs = "".join("<tr>" + "".join(f'<td class="{cls(i)}">{c}</td>' for i, c in enumerate(r)) + "</tr>" for r in rows)
    return f"<table><thead><tr>{th}</tr></thead><tbody>{trs}</tbody></table>"


def summary_lines(L: dict, O: dict | None, week_ago: dict | None) -> list[str]:
    M = L.get("markets", {})
    out = []
    spx = M.get("^GSPC")
    if spx and spx.get("w1") is not None:
        s = f"The S&amp;P 500 {'rose' if spx['w1'] > 0 else 'fell' if spx['w1'] < 0 else 'was flat'}"
        s += f" {pct(abs(spx['w1']), sign=False)} over the week to {num(spx['price'])}" if spx["w1"] else f" over the week at {num(spx['price'])}"
        if O and O.get("record"):
            below = (spx["price"] / O["record"] - 1) * 100
            s += (f", {pct(abs(below), sign=False)} below its record close of {num(O['record'])} ({mdy(O.get('record_day'))})"
                  if below < -0.05 else ", at a record high")
        out.append(s + ".")
    parts = []
    for sym, name in (("^IXIC", "the Nasdaq"), ("^SOX", "the chip index (SOX)"), ("^RUT", "small caps (Russell 2000)")):
        m = M.get(sym)
        if m and m.get("w1") is not None:
            parts.append(f"{name} {pct(m['w1'])}")
    if parts:
        out.append("Weekly moves: " + ", ".join(parts) + ".")
    tnx = M.get("^TNX")
    if tnx and tnx.get("w1") is not None and tnx.get("price"):
        bp = (tnx["price"] - tnx["price"] / (1 + tnx["w1"] / 100)) * 100
        out.append(f"The 10-year Treasury yield ended at {tnx['price']:.2f}%, {'up' if bp > 0 else 'down'} "
                   f"{abs(bp):.0f} basis points on the week." if round(bp) else
                   f"The 10-year Treasury yield ended at {tnx['price']:.2f}%, little changed on the week.")
    vix = (L.get("vol") or {}).get("VIX")
    if vix and vix.get("value") is not None:
        s = f"The VIX volatility index is {vix['value']:.1f}"
        if vix.get("pct10") is not None:
            s += f", higher than {vix['pct10']:.0f}% of readings over the last 10 years"
        out.append(s + ".")
    parts = []
    for sym, name in (("BZ=F", "Brent crude"), ("GC=F", "gold"), ("DX-Y.NYB", "the dollar index"), ("BTC-USD", "bitcoin")):
        m = M.get(sym)
        if m and m.get("w1") is not None:
            parts.append(f"{name} {pct(m['w1'])} to {price_text(m)}")
    if parts:
        out.append("Elsewhere: " + "; ".join(parts) + ".")
    B = L.get("baskets") or {}
    parts = []
    for key, name in (("ai", "AI basket"), ("memory", "memory-chip basket"), ("privcredit", "private-credit basket")):
        b = B.get(key)
        if b and b.get("dd") is not None:
            parts.append(f"the {name} is {pct(abs(b['dd']), sign=False)} below its {mdy(b.get('peak'))} peak" if b["dd"] < -0.05
                         else f"the {name} is at its peak")
    if parts:
        out.append(parts[0][0].upper() + "; ".join(parts)[1:] + ".")
    return out


def build_html(L: dict, O: dict | None, news: dict, cache: Cache | None, now: dt.datetime, today: dt.date,
               rolling: bool = False) -> tuple[str, dict]:
    start, end = period(today)
    so_far = rolling and today.weekday() < 5  # a weekday's report covers the seven days to today
    start_utc = dt.datetime.combine(start, dt.time(5, 0), tzinfo=dt.timezone.utc)  # about midnight Eastern
    title = f"Week in Review: {span_label(start, end)}"
    M = L.get("markets", {})
    pages = (L.get("meta") or {}).get("pages_url") or ""
    week_ago = nearest_snapshot(cache, now - dt.timedelta(days=7))
    O = O if O and O.get("windows") else None
    parts = []

    # summary and key tiles
    parts.append("<h2>The week in brief</h2><ul class=\"summary\">" + "".join(f"<li>{s}</li>" for s in summary_lines(L, O, week_ago)) + "</ul>")
    tiles = []
    for sym in ("^GSPC", "^IXIC", "^TNX", "^VIX", "BZ=F", "GC=F", "DX-Y.NYB", "BTC-USD"):
        m = M.get(sym)
        if m:
            tiles.append(f'<div class="tile"><div class="l">{esc(m["name"])}</div><div class="v">{esc(price_text(m))}</div>'
                         f'<div class="s">{week_change(m)} <span class="muted">this week</span></div></div>')
    if tiles:
        parts.append('<div class="tiles">' + "".join(tiles) + "</div>")

    # what happened: official figures released, bank failures and company filing flags in the period
    parts.append("<h2>What happened</h2>")
    rel = released(cache, L, start_utc, now)
    if rel:
        rows = [[mdy(to_et(r["seen"]).date(), False), esc(r["name"]), esc(obs_label(r["date"], r.get("freq"))),
                 f"<b>{esc(reading(r.get('value'), r))}</b>", esc(reading(r.get("prev"), r))] for r in rel]
        parts.append("<h3>Official figures released</h3><p class=\"small muted\">Weekly, monthly and quarterly series that "
                     "published a new figure during these days (FRED, from the agencies that publish them).</p>"
                     + table(["First seen", "Measure", "Period", "Reading", "Before"], rows, left=3, hide={4}))
    fed = L.get("fed_range")
    if fed:
        parts.append(f"<p><b>Fed funds target range:</b> {esc(fed)}.</p>")
    fails = [f for f in (L.get("failures") or []) if start.isoformat() <= f.get("closed", "") <= end.isoformat()]
    n_year = sum(1 for f in (L.get("failures") or []) if f.get("closed", "")[:4] == str(end.year))
    if fails:
        rows = [[mdy(f["closed"], False), esc(f.get("bank", "")), esc(f"{f.get('city', '')}, {f.get('state', '')}"),
                 "n/a" if f.get("assets_k") is None else f"${num(f['assets_k'] / 1e6, 2)}B", esc(f.get("acquirer") or "")]
                for f in fails]
        parts.append(f"<h3>US bank failures</h3><p class=\"small muted\">{n_year} so far in {end.year} (FDIC).</p>"
                     + table(["Closed", "Bank", "Where", "Assets", "Taken over by"], rows, left=3, hide={4}))
    else:
        parts.append(f"<p><b>US bank failures:</b> none in these days; {n_year} so far in {end.year} (FDIC).</p>")
    flags = [f for f in ((L.get("filings") or {}).get("flags") or []) if f.get("kind") != "overdue"
             and start.isoformat() <= f.get("date", "") <= end.isoformat()]
    if flags:
        rows = [[mdy(f["date"], False), esc(f["company"]) + f' <span class="small muted">{esc(f["ticker"])}</span>', esc(f["form"]),
                 (f'<a href="{esc(f["url"])}">' + esc(f["text"]) + "</a>") if f.get("url") else esc(f["text"])] for f in flags]
        parts.append("<h3>Company filings flagged</h3><p class=\"small muted\">Late-filing notices and notable 8-K items from "
                     "the companies this report tracks (SEC EDGAR).</p>" + table(["Filed", "Company", "Form", "What it is"], rows, left=4))

    # markets
    rows = []
    for sym in KEY_MARKETS:
        m = M.get(sym)
        if not m:
            continue
        rows.append([esc(m["name"]), esc(price_text(m)), week_change(m), chg(m.get("m1")), chg(m.get("ytd")),
                     chg(m.get("off_peak")) + f'<div class="small muted">peak {mdy(m.get("peak_date"))}</div>'])
    parts.append("<h2>Markets</h2>" + table(["Market", "Last", "Week", "Month", "Year to date", "From 3-year peak"], rows, hide={3, 4}))

    movers = [m for m in M.values() if m.get("group") in MOVER_GROUPS and m.get("w1") is not None]
    up = sorted(movers, key=lambda m: -m["w1"])[:6]
    down = sorted(movers, key=lambda m: m["w1"])[:6]
    mk = lambda ms: table(["Name", "Last", "Week"], [[esc(m["name"]), esc(price_text(m)), week_change(m)] for m in ms])  # noqa: E731
    parts.append("<h3>Biggest rises and falls in the watchlists</h3><div class=\"two\"><div>" + mk(up) + "</div><div>" + mk(down) + "</div></div>")

    # AI and memory
    rows = []
    for m in sorted([m for m in M.values() if m.get("group") in ("ai", "memory")], key=lambda m: -(m.get("w1") or 0)):
        rows.append([esc(m["name"]) + f' <span class="small muted">{"memory" if m["group"] == "memory" else "AI"}</span>',
                     esc(price_text(m)), week_change(m), chg(m.get("y1")), chg(m.get("off_peak"))])
    parts.append("<h2>AI and memory stocks</h2><p class=\"small muted\">Sorted by the week\u2019s change. Last column: "
                 "distance from each stock\u2019s 3-year high.</p>"
                 + table(["Name", "Last", "Week", "1 year", "From 3-year high"], rows, hide={3}))

    # economy
    cal = L.get("calendar") or []
    done = [c for c in cal if start.isoformat() <= c["date"] <= end.isoformat() and c.get("importance", 0) >= 2]
    rows = [[f"{mdy(c['date'], False)}", esc(c.get("time_et") or c.get("when_text") or ""), esc(c["title"])] for c in done]
    parts.append("<h2>Economy</h2>")
    if rows:
        parts.append("<h3>Scheduled events in these days</h3>" + table(["Day", "Time ET", "Event"], rows, left=3))
    rows = [[esc(t["label"]), f"<b>{esc(t.get('value', 'n/a'))}</b>", esc(t.get("sub") or ""),
             mdy(t.get("date")) if t.get("date") else ""] for t in (L.get("tiles") or [])]
    if rows:
        parts.append("<h3>Latest readings</h3>" + table(["Measure", "Latest", "Context", "As of"], rows, left=1, hide={2}))

    # news
    stories = week_stories(cache, news, start_utc, now)
    if stories:
        items = "".join(f'<li><a href="{esc(s["link"])}">{esc(s["title"])}</a> <span class="small muted">'
                        f'{s["n_outlets"]} outlets \u00b7 first seen {mdy(s["first"], False)}</span></li>' for s in stories)
        parts.append("<h2>Most-covered stories</h2><p class=\"small muted\">Headlines from about 40 news feeds, grouped into stories "
                     "by matching words, ranked by how many outlets ran them.</p><ol class=\"stories\">" + items + "</ol>")
    days = [d for d in ((L.get("tone") or {}).get("days") or []) if start.isoformat() <= d["date"] <= end.isoformat()]
    if days:
        rows = [[mdy(d["date"], False), num(d["headlines"], 0), pct(d.get("neg_share"), sign=False), pct(d.get("pos_share"), sign=False),
                 chg(d.get("net"), signed(d.get("net")))] for d in days]
        parts.append("<h3>Headline tone by day</h3><p class=\"small muted\">Share of headlines with more negative than positive finance "
                     "words (Loughran-McDonald word lists), and the reverse. Net = positive minus negative.</p>"
                     + table(["Day", "Headlines", "Negative", "Positive", "Net"], rows))

    # next week
    horizon = (end + dt.timedelta(days=9)).isoformat()
    nxt = [c for c in cal if end.isoformat() < c["date"] <= horizon and c.get("importance", 0) >= 2]
    if nxt:
        rows = [[f"{DAYS[dt.date.fromisoformat(c['date']).weekday()][:3]} {mdy(c['date'], False)}", esc(c.get("time_et") or c.get("when_text") or ""),
                 esc(c["title"]) + (" (estimated date)" if c.get("est") else "") + (" <b>(major)</b>" if c.get("importance", 0) >= 3 else "")]
                for c in nxt]
        parts.append("<h2>Coming up</h2>" + table(["Day", "Time ET", "Event"], rows, left=3))
    earn = [c for c in cal if c.get("kind") == "earnings" and end.isoformat() < c["date"] <= horizon]
    if earn:
        parts.append("<p><b>Earnings from the companies this report tracks:</b> " + "; ".join(
            f"{esc(c['title'])} ({mdy(c['date'], False)}{', estimated' if c.get('est') else ''})" for c in earn) + ".</p>")

    # health and method
    H = L.get("health") or {}
    checks = H.get("checks") or []
    bad = [s["source"] for s in H.get("sources", []) if not s.get("ok")]
    parts.append(
        f'<div class="note"><b>Data health on the last run:</b> {H.get("ok", 0)} of {H.get("ok", 0) + H.get("failed", 0)} sources '
        f'answered{" (" + str(H.get("partial")) + " in part)" if H.get("partial") else ""}; '
        f'{sum(1 for c in checks if c.get("ok"))} of {len(checks)} cross-checks passed.'
        + (f' Late: {esc(", ".join(bad))}; their last good copies were used.' if bad else "")
        + " Sources: FRED (St. Louis Fed), the Federal Reserve, New York Fed, U.S. Treasury, FDIC, CFTC, Cboe, BEA, "
          "Yahoo Finance prices and about 40 news feeds.</div>")

    live = f' Live pages: <a href="{esc(pages)}">{esc(pages)}</a>.' if pages else ""
    kicker = f" \u00b7 the seven days to {DAYS[today.weekday()]}, updated daily" if so_far else ""
    body = "\n".join(parts)
    page = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<meta name="referrer" content="no-referrer">
<base target="_blank">
<title>{esc(title)} \u00b7 Market Truths</title>
<style>{CSS}</style>
</head>
<body>
<header class="mast"><div class="wrap">
<div class="kicker">Market Truths \u00b7 Week in Review{esc(kicker)}</div>
<h1>{esc(span_label(start, end))}</h1>
<p class="dek">Built {esc(when_et(now))} from public data by fixed rules. No AI wrote this report. Facts only: what moved, what
was released, what happened and what is scheduled. No forecasts and no bull or bear case. Not investment advice.</p>
</div></header>
<main class="wrap">
{body}
<footer>Market Truths {esc(__version__)}. Every sentence above is a fixed template filled in with numbers from the data; nothing
is written by AI. The program code was written with the help of Claude, an AI model made by Anthropic; Anthropic (ANT) is
tracked here by the same rules as every other company.{live}</footer>
</main>
</body>
</html>
"""
    entry = {"title": title, "week_start": start.isoformat(), "week_end": end.isoformat(), "built": iso(now), "so_far": so_far}
    return page, entry


# ---------------------------------------------------------------- PDF and index

def find_browser() -> str | None:
    for name in ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "msedge", "chrome"):
        p = shutil.which(name)
        if p:
            return p
    for p in (r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe", r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
              r"C:\Program Files\Google\Chrome\Application\chrome.exe"):
        if os.path.exists(p):
            return p
    return None


@contextlib.contextmanager
def plain_dll_search():
    """In the Windows program, PyInstaller points the DLL search at its own folder, and a process started from it
    inherits that; Edge must load its own and the system's DLLs, so the search goes back to normal while it starts."""
    if not (sys.platform == "win32" and getattr(sys, "frozen", False)):
        yield
        return
    import ctypes
    k = ctypes.windll.kernel32
    buf = ctypes.create_unicode_buffer(32768)
    old = buf.value if k.GetDllDirectoryW(len(buf), buf) else None
    k.SetDllDirectoryW(None)
    try:
        yield
    finally:
        k.SetDllDirectoryW(old)


def print_pdf(html_path: Path, pdf_path: Path) -> bool:
    exe = find_browser()
    if not exe:
        return False
    with tempfile.TemporaryDirectory() as profile:
        cmd = [exe, "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", f"--user-data-dir={profile}",
               "--no-pdf-header-footer", "--print-to-pdf-no-header", f"--print-to-pdf={pdf_path}", html_path.absolute().as_uri()]
        if sys.platform.startswith("linux"):
            cmd.insert(1, "--no-sandbox")
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)  # no console window from the Windows program
        try:
            # stdin from DEVNULL: the windowed program has no console input to hand on
            with plain_dll_search():
                subprocess.run(cmd, check=True, timeout=180, stdin=subprocess.DEVNULL, capture_output=True, creationflags=flags)
        except subprocess.CalledProcessError as e:
            log.warning("PDF printing failed: %s exited with %s: %s", Path(exe).name, e.returncode,
                        (e.stderr or b"")[-400:].decode("utf-8", "replace").strip())
            return False
        except (OSError, subprocess.SubprocessError) as e:
            log.warning("PDF printing failed: %r", e)
            return False
    return pdf_path.exists() and pdf_path.stat().st_size > 2000


def update_index(out: Path, entry: dict | None, latest: dict | None = None) -> dict:
    """reports: one entry per week's final report, newest first. latest: the report rebuilt daily (kept as it is
    when not given)."""
    p = out / "index.json"
    try:
        idx = json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        idx = {}
    reports = idx.get("reports", [])
    if entry:
        reports = [r for r in reports if r.get("html") != entry["html"]] + [entry]
        reports.sort(key=lambda r: r.get("week_end", ""), reverse=True)
    idx = {"updated": (latest or entry or {}).get("built") or idx.get("updated"), "latest": latest or idx.get("latest"),
           "reports": reports}
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(idx, indent=1, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, p)
    return idx


def run(data: Path, cache_dir: Path | None, out: Path, pdf: bool = True, today: dt.date | None = None,
        rolling: bool = False) -> dict:
    """Writes the week's final report (<last-day>.html), or with rolling the latest one (latest.html), which on a
    weekend is the full week just ended and is kept as that week's final report as well."""
    L = json.loads((data / "latest.json").read_text(encoding="utf-8"))
    O = json.loads((data / "odds.json").read_text(encoding="utf-8")) if (data / "odds.json").exists() else None
    news = json.loads((data / "news.json").read_text(encoding="utf-8")) if (data / "news.json").exists() else {}
    cache = Cache(str(cache_dir)) if cache_dir and Path(cache_dir).exists() else None
    now = utcnow()
    today = today or to_et(now).date()
    page, entry = build_html(L, O, news, cache, now, today, rolling)
    out.mkdir(parents=True, exist_ok=True)
    first = "latest" if rolling else entry["week_end"]
    html_path = out / f"{first}.html"
    tmp = html_path.with_suffix(".tmp")
    tmp.write_text(page, encoding="utf-8")
    os.replace(tmp, html_path)
    made_pdf = bool(pdf) and print_pdf(html_path, out / f"{first}.pdf")
    final = None
    if not rolling or not entry["so_far"]:
        name = entry["week_end"]
        if rolling:
            shutil.copyfile(html_path, out / f"{name}.html")
            if made_pdf:
                shutil.copyfile(out / f"{first}.pdf", out / f"{name}.pdf")
        final = {**entry, "html": f"{name}.html", "pdf": f"{name}.pdf" if made_pdf else None}
    latest = {**entry, "html": "latest.html", "pdf": "latest.pdf" if made_pdf else None} if rolling else None
    update_index(out, final, latest)
    return latest or final


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Build the Market Truths Week in Review")
    ap.add_argument("--data", default="site/data")
    ap.add_argument("--cache", default="cache")
    ap.add_argument("--out", default="reports")
    ap.add_argument("--no-pdf", action="store_true")
    ap.add_argument("--rolling", action="store_true", help="write the latest report (latest.html), rebuilt daily")
    ap.add_argument("--today", help="YYYY-MM-DD in Eastern time (default: today)")
    a = ap.parse_args(argv)
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    entry = run(Path(a.data), Path(a.cache), Path(a.out), not a.no_pdf, dt.date.fromisoformat(a.today) if a.today else None,
                a.rolling)
    print(json.dumps(entry, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
