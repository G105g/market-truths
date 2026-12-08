"""Release and event calendar: Fed meetings, BLS and BEA releases, weekly claims, manual events."""
from __future__ import annotations

import datetime as dt
import re

from . import config
from .util import et_to_utc, iso

MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]


def _short_months(s: str) -> str:
    for m in MONTHS:
        s = s.replace(m, m[:3])
    return s


def bea_event(title: str) -> tuple[str, int] | None:
    """The BEA releases that move markets, with short titles; None for the rest (county GDP, tourism, ...)."""
    ref = title.split(", ", 1)[1] if ", " in title else ""
    if title.startswith("Personal Income and Outlays"):
        return f"PCE inflation and spending, {_short_months(ref)}", 3
    if title.startswith("U.S. International Trade in Goods and Services"):
        return f"Trade balance, {_short_months(ref)}", 1
    m = re.match(r"(?:GDP|Gross Domestic Product) \((Advance|Second|Third) Estimate\)", title)
    if m:
        q = re.search(r"(\d)(?:st|nd|rd|th) Quarter(?: and Year)? (\d{4})", title)
        when = f"Q{q.group(1)} {q.group(2)}" if q else ""
        extra = " and corporate profits" if "Corporate Profits" in title else ""
        return f"GDP{extra}, {when} ({m.group(1).lower()} estimate)", 3
    return None


def _thanksgiving(year: int) -> dt.date:
    d = dt.date(year, 11, 1)
    return d + dt.timedelta(days=(3 - d.weekday()) % 7 + 21)


def claims_dates(start: dt.date, weeks: int = 10) -> list[dt.date]:
    out = []
    d = start + dt.timedelta(days=(3 - start.weekday()) % 7)
    for _ in range(weeks):
        holiday = d in (dt.date(d.year, 12, 25), dt.date(d.year, 1, 1), _thanksgiving(d.year))
        out.append(d - dt.timedelta(days=1) if holiday else d)
        d += dt.timedelta(days=7)
    return out


def build_calendar(fomc: list[dict], bea: list[dict], today: dt.date, past_days: int = 10, ahead_days: int = 120) -> list[dict]:
    lo, hi = today - dt.timedelta(days=past_days), today + dt.timedelta(days=ahead_days)
    ev = []

    def add(date_s, hhmm, title, kind, importance, source, url, note=None):
        d = dt.date.fromisoformat(date_s)
        if not (lo <= d <= hi):
            return
        when = et_to_utc(d, *map(int, hhmm.split(":"))) if hhmm else None
        ev.append({"date": date_s, "time_et": hhmm, "utc": iso(when), "title": title, "kind": kind,
                   "importance": importance, "source": source, "url": url, "note": note})

    for m in fomc:
        add(m["end"], "14:00", "Fed rate decision" + (" with new projections" if m["sep"] else ""), "fed", 3,
            "Federal Reserve", "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm",
            f"Meeting {m['start']} to {m['end']}; press conference 2:30 p.m. ET")
    for key, (name, hhmm, rows) in config.BLS_SCHEDULE.items():
        imp = 3 if key in ("CPI", "JOBS") else 2
        url = {"CPI": "https://www.bls.gov/cpi/", "JOBS": "https://www.bls.gov/ces/", "JOLTS": "https://www.bls.gov/jlt/",
               "PPI": "https://www.bls.gov/ppi/"}[key]
        for date_s, ref in rows:
            add(date_s, hhmm, f"{name}, {ref}", "data", imp, "BLS", url, f"Schedule checked {config.BLS_SCHEDULE_CHECKED}")
    for e in bea:
        hit = bea_event(e["title"])
        if hit:
            add(e["date"], e.get("time") or "08:30", hit[0], "data", hit[1], "BEA", "https://www.bea.gov/news/schedule", e["title"])
    for d in claims_dates(today - dt.timedelta(days=past_days), weeks=(past_days + ahead_days) // 7 + 1):
        add(d.isoformat(), "08:30", "Weekly jobless claims", "data", 1, "US Labor Department", "https://www.dol.gov/ui/data.pdf",
            "Usually Thursday; Wednesday when Thursday is a holiday")
    for m in config.MANUAL_EVENTS:
        add(m["date"], m.get("time"), m["title"], m["kind"], 2, m["source"], m["url"], f"Entered by hand; checked {config.MANUAL_EVENTS_CHECKED}")
    ev.sort(key=lambda e: (e["date"], e["time_et"] or "99:99", -e["importance"]))
    return ev
