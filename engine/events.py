"""Release and event calendar: Fed meetings, speeches and releases, BLS and BEA data, weekly claims, Treasury auctions,
other central banks, market holidays and expirations, earnings, and events entered by hand."""
from __future__ import annotations

import datetime as dt
import html
import re

from . import config, earnings, marketcal
from .util import et_to_utc, iso, to_et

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


FED_CAL_URL = "https://www.federalreserve.gov/newsevents/calendar.htm"
# Fed statistical releases worth a line on the calendar: (title prefix, short title, importance)
FED_STATS = [
    ("G.17", "Industrial production (Fed G.17)", 2),
    ("Senior Loan Officer", "Bank lending survey (Fed SLOOS)", 2),
    ("H.4.1", "Fed balance sheet (H.4.1)", 1),
    ("G.19", "Consumer credit (Fed G.19)", 1),
    ("Z.1", "Household and business balance sheets (Fed Z.1)", 1),
    ("H.6", "Money supply (Fed H.6)", 1),
    ("Senior Credit Officer", "Dealer financing survey (Fed SCOOS)", 1),
]


def _clock(s: str | None) -> str | None:
    """'2:15 p.m.' -> '14:15'"""
    m = re.match(r"\s*(\d{1,2}):(\d{2})\s*([ap])\.?\s*m", s or "", re.I)
    if not m:
        return None
    hh = int(m.group(1)) % 12 + (12 if m.group(3).lower() == "p" else 0)
    return f"{hh:02d}:{m.group(2)}"


def _plain(s: str | None) -> str:
    s = html.unescape(html.unescape(s or ""))
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", s)).strip()


def fed_events(raw: list[dict]) -> list[dict]:
    """The Fed Board's public calendar (speeches, testimony, minutes, Beige Book, selected statistical releases)."""
    out = []
    for e in raw or []:
        month, typ, title = e.get("month") or "", e.get("type") or "", (e.get("title") or "").strip()
        if not re.match(r"^\d{4}-\d{2}$", month):
            continue
        days = [int(x) for x in re.findall(r"\d+", e.get("days") or "")]
        hhmm = _clock(e.get("time"))
        desc, loc = _plain(e.get("description")), _plain(e.get("location"))
        item = None
        if typ in ("Speeches", "Testimony"):
            m = re.match(r"(Speech|Discussion|Testimony|Remarks|Panel)\s*-\s*(.+)", title)
            if not m:
                continue
            what, who = m.group(1), re.sub(r"\s+", " ", m.group(2)).strip()
            chair = bool(re.search(r"\bChair(man)?\b", who)) and "Vice Chair" not in who
            verb = {"Speech": "Speech by", "Testimony": "Testimony by", "Discussion": "Discussion with"}.get(what, what + ":")
            item = {"title": f"{verb} {who}", "kind": "fed", "importance": 3 if chair else 2,
                    "note": " · ".join(x for x in (desc, loc) if x) or None}
        elif typ == "FOMC" and title.startswith("FOMC Minutes"):
            item = {"title": "Fed meeting minutes", "kind": "fed", "importance": 2, "note": desc or None}
        elif typ == "Beige":
            item = {"title": "Beige Book (Fed survey of regional business conditions)", "kind": "fed", "importance": 2, "note": None}
        elif typ == "Board" and "Open Board Meeting" in title:
            item = {"title": "Fed Board open meeting", "kind": "fed", "importance": 1, "note": desc or None}
        elif typ == "Stat":
            hit = next((x for x in FED_STATS if title.startswith(x[0])), None)
            if hit:
                item = {"title": hit[1], "kind": "data", "importance": hit[2], "note": title}
        if not item:
            continue
        for d in days:
            try:
                day = dt.date(int(month[:4]), int(month[5:7]), d)
            except ValueError:
                continue
            # every Fed date links to the Fed's own calendar of events
            out.append({**item, "date": day.isoformat(), "time": hhmm, "source": "Federal Reserve", "url": FED_CAL_URL})
    return out


def build_calendar(fomc: list[dict], bea: list[dict], today: dt.date, past_days: int = 10, ahead_days: int = 120,
                   fedcal: list[dict] | None = None, auctions: dict | None = None, earn_rows: list[dict] | None = None,
                   later_earnings: bool = False) -> list[dict]:
    """Dated events from past_days before today to ahead_days after it. later_earnings adds the estimated reports
    after each company's next one (for the year calendar)."""
    lo, hi = today - dt.timedelta(days=past_days), today + dt.timedelta(days=ahead_days)
    ev = []
    seen = set()

    def add(date_s, hhmm, title, kind, importance, source, url, note=None, utc=None, **extra):
        d = dt.date.fromisoformat(date_s)
        if not (lo <= d <= hi) or (date_s, title) in seen:
            return
        seen.add((date_s, title))
        when = utc or (et_to_utc(d, *map(int, hhmm.split(":"))) if hhmm else None)
        ev.append({"date": date_s, "time_et": hhmm, "utc": iso(when), "title": title, "kind": kind,
                   "importance": importance, "source": source, "url": url, "note": note, **extra})

    for m in fomc:
        add(m["end"], "14:00", "Fed rate decision" + (" with new projections" if m["sep"] else ""), "fed", 3,
            "Federal Reserve", FED_CAL_URL, f"Meeting {m['start']} to {m['end']}; press conference 2:30 p.m. ET", decision=True)
    for e in fed_events(fedcal or []):
        add(e["date"], e["time"], e["title"], e["kind"], e["importance"], e["source"], e["url"], e["note"])
    # minutes come three weeks after each decision and the Beige Book two weeks before it (Fed practice)
    for m in fomc:
        end = dt.date.fromisoformat(m["end"])
        mins, beige = end + dt.timedelta(days=21), end - dt.timedelta(days=14)
        def near(title, day, gap=7):
            return any(e["title"] == title and abs((dt.date.fromisoformat(e["date"]) - day).days) <= gap for e in ev)
        if not near("Fed meeting minutes", mins):
            add(mins.isoformat(), "14:00", "Fed meeting minutes", "fed", 2, "Federal Reserve", FED_CAL_URL,
                f"Meeting of {m['start']} to {m['end']}; minutes are released three weeks after each decision")
        if not near("Beige Book (Fed survey of regional business conditions)", beige):
            add(beige.isoformat(), "14:00", "Beige Book (Fed survey of regional business conditions)", "fed", 2, "Federal Reserve",
                FED_CAL_URL, "Published two weeks before each Fed meeting")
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
    for a in (auctions or {}).get("upcoming", []):
        nominal = a["kind"] in ("Note", "Bond")
        amt = f"${a['amount'] / 1e9:.0f} billion offered" if a.get("amount") else None
        add(a["date"], a.get("time_et") or "13:00", f"Treasury auction: {a['title']}", "auction", 2 if nominal else 1, "TreasuryDirect",
            "https://www.treasurydirect.gov/auctions/upcoming/", amt)
    for code, name, zone, hhmm, url, dates in config.CENTRAL_BANKS:
        for ds in dates:
            d = dt.date.fromisoformat(ds)
            if hhmm:
                utc = marketcal.local_to_utc(d, *map(int, hhmm.split(":")), zone)
                et = to_et(utc)
                add(et.date().isoformat(), et.strftime("%H:%M"), name, "global", 2, code, url,
                    f"Schedule read from the bank's site on {config.CENTRAL_BANKS_CHECKED}", utc=utc)
            else:
                add(ds, None, name, "global", 2, code, url,
                    f"Decision usually around midday Tokyo time, late evening the day before in New York. Schedule read from the bank's site on {config.CENTRAL_BANKS_CHECKED}",
                    when_text="Tokyo time, varies")
    for e in marketcal.market_events(lo, hi):
        url = "https://www.nyse.com/markets/hours-calendars" if "close" in e["title"].lower() else "https://www.theocc.com/"
        add(e["date"].isoformat(), e["time"], e["title"], "market", e["importance"], "Exchange rules", url, e["note"])
    for e in earnings.calendar_events(earn_rows or []) + (earnings.later_events(earn_rows or [], hi) if later_earnings else []):
        add(e["date"], None, e["title"], "earnings", e["importance"], e["source"], e["url"], e["note"],
            when_text=e["when_text"], est=e["est"], sym=e["sym"], tags=e["tags"])
    for m in config.MANUAL_EVENTS:
        add(m["date"], m.get("time"), m["title"], m["kind"], 2, m["source"], m["url"], f"Entered by hand; checked {config.MANUAL_EVENTS_CHECKED}")
    ev.sort(key=lambda e: (e["date"], e["time_et"] or "99:99", -e["importance"]))
    return ev
