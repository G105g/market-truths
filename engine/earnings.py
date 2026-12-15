"""Earnings dates for market leaders and AI names, without any paid or keyed feed.

Order of trust: a date the company announced (entered by hand with its source) > one year after the same report
last year, read from the company's 8-K filings (item 2.02) when the SEC check is on > the company's usual report
week. Estimates are always labeled as estimates."""
from __future__ import annotations

import datetime as dt

from . import config

DAY = dt.timedelta(days=1)


def nearest_weekday(d: dt.date, weekday: int | None) -> dt.date:
    """The given weekday closest to d (ties go forward); None means the nearest Monday-to-Friday."""
    if weekday is None:
        return d + DAY * (2 if d.weekday() == 5 else 1 if d.weekday() == 6 else 0)
    delta = (weekday - d.weekday()) % 7
    if delta > 3:
        delta -= 7
    return d + dt.timedelta(days=delta)


def usual_dates(usual: list[tuple], years) -> list[dt.date]:
    out = []
    for y in years:
        for m, d, wd in usual:
            out.append(nearest_weekday(dt.date(y, m, d), wd))
    return sorted(out)


def sec_report_dates(sec: dict) -> dict[str, list[dt.date]]:
    """8-K filings with item 2.02 (results of operations) by ticker."""
    out: dict[str, list[dt.date]] = {}
    for c in (sec or {}).get("companies", []):
        ds = sorted({dt.date.fromisoformat(f["date"]) for f in c.get("filings", [])
                     if f.get("form") in ("8-K", "8-K/A") and "2.02" in (f.get("items") or "")})
        if ds:
            out[c["ticker"]] = ds
    return out


def plan(today: dt.date, sec: dict | None = None) -> list[dict]:
    """One row per watched company: next report (confirmed or estimated) and the last one when known."""
    filed = sec_report_dates(sec or {})
    rows = []
    for sym, name, tags, timing, usual, ir in config.EARNINGS:
        conf = config.EARNINGS_CONFIRMED.get(sym)
        past = list(filed.get(sym, []))
        c_date = dt.date.fromisoformat(conf["date"]) if conf else None
        if c_date and c_date < today:
            past.append(c_date)
        last = max(past) if past else None
        nxt, basis, src = None, None, None
        if c_date and c_date >= today:
            nxt, basis, src = c_date, "confirmed", conf
        if nxt is None and filed.get(sym):
            cands = [d + 364 * DAY for d in filed[sym] if d + 364 * DAY >= today and (last is None or d + 364 * DAY > last + 40 * DAY)]
            if cands:
                nxt, basis = min(cands), "last_year"
        if nxt is None and usual:
            # an estimate stays on show for three days after its date, since nothing tells us it has passed
            floor = today - 3 * DAY
            cands = [d for d in usual_dates(usual, (today.year - 1, today.year, today.year + 1))
                     if d >= floor and (last is None or d > last + 40 * DAY)]
            if cands:
                nxt, basis = cands[0], "usual"
        rows.append({
            "sym": sym, "name": name, "tags": tags, "ir": ir,
            "timing": (src or {}).get("timing", timing) if basis == "confirmed" else timing,
            "next": nxt.isoformat() if nxt else None, "basis": basis,
            "source": (src or {}).get("source"), "source_url": (src or {}).get("url"), "checked": (src or {}).get("checked"),
            "last": last.isoformat() if last else None, "last_from": "sec" if filed.get(sym) else ("confirmed" if last else None),
            "mega": sym in config.MEGA_CAPS,
        })
    rows.sort(key=lambda r: (r["next"] or "9999", r["name"]))
    return rows


BASIS_TEXT = {
    "confirmed": "Date announced by the company",
    "last_year": "Estimate: one year after the same report last year (SEC filings)",
    "usual": "Estimate from the company's usual report week; not yet announced",
}
TIMING_TEXT = {"after": "After the close", "before": "Before the open", None: "Time not set"}
LATER_TEXT = "Estimate from the company's usual report week, a later quarter; not yet announced"


def later_events(rows: list[dict], until: dt.date) -> list[dict]:
    """The reports after the next one, up to a date, from each company's usual report weeks. These fill the
    year calendar; every one is an estimate and says so."""
    usual = {sym: weeks for sym, _n, _t, _tm, weeks, _ir in config.EARNINGS}
    out = []
    for r in rows:
        weeks = usual.get(r["sym"])
        if not weeks:
            continue
        after = dt.date.fromisoformat(r["next"] or r["last"] or until.isoformat())
        for d in usual_dates(weeks, range(after.year, until.year + 1)):
            if d > after + 40 * DAY and d <= until:
                out.append({"date": d.isoformat(), "time": None, "title": f"{r['name']} earnings ({r['sym']})", "kind": "earnings",
                            "importance": 1, "source": r["name"], "url": r["ir"], "note": LATER_TEXT,
                            "when_text": TIMING_TEXT.get(r["timing"], "Time not set"), "est": True, "sym": r["sym"], "tags": r["tags"]})
    return out


def calendar_events(rows: list[dict]) -> list[dict]:
    out = []
    for r in rows:
        if r["last"]:
            out.append({"date": r["last"], "time": None, "title": f"{r['name']} earnings ({r['sym']})", "kind": "earnings",
                        "importance": 3 if r["mega"] else 2, "source": "SEC filing" if r["last_from"] == "sec" else (r["source"] or r["name"]),
                        "url": r["ir"], "note": "Reported", "when_text": TIMING_TEXT.get(r["timing"], "Time not set"),
                        "est": False, "sym": r["sym"], "tags": r["tags"]})
        if not r["next"]:
            continue
        est = r["basis"] != "confirmed"
        imp = 1 if est else (3 if r["mega"] else 2)
        # the "est" flag marks an estimate; each page words it its own way, so the title stays plain
        out.append({"date": r["next"], "time": None, "title": f"{r['name']} earnings ({r['sym']})",
                    "kind": "earnings", "importance": imp, "source": r["source"] or r["name"],
                    "url": r["source_url"] or r["ir"], "note": BASIS_TEXT[r["basis"]] + (f"; checked {r['checked']}" if r.get("checked") else ""),
                    "when_text": TIMING_TEXT.get(r["timing"], "Time not set"), "est": est, "sym": r["sym"], "tags": r["tags"]})
    return out
