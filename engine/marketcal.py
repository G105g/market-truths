"""Dates that follow fixed published rules: NYSE holidays and early closes, options expiration days,
and clock changes for meetings held in Europe and Japan."""
from __future__ import annotations

import datetime as dt

DAY = dt.timedelta(days=1)


def nth_weekday(year: int, month: int, weekday: int, n: int) -> dt.date:
    d = dt.date(year, month, 1)
    return d + dt.timedelta(days=(weekday - d.weekday()) % 7 + 7 * (n - 1))


def last_weekday(year: int, month: int, weekday: int) -> dt.date:
    d = dt.date(year + (month == 12), month % 12 + 1, 1) - DAY
    return d - dt.timedelta(days=(d.weekday() - weekday) % 7)


def easter(year: int) -> dt.date:
    """Western Easter Sunday (anonymous Gregorian algorithm)."""
    a, b, c = year % 19, year // 100, year % 100
    d, e = b // 4, b % 4
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = c // 4, c % 4
    l_ = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * l_) // 451
    month = (h + l_ - 7 * m + 114) // 31
    day = (h + l_ - 7 * m + 114) % 31 + 1
    return dt.date(year, month, day)


def _observed(d: dt.date) -> dt.date:
    """NYSE rule 7.2: a Saturday holiday is taken the Friday before, a Sunday holiday the Monday after."""
    return d - DAY if d.weekday() == 5 else d + DAY if d.weekday() == 6 else d


def nyse_holidays(year: int) -> dict[dt.date, str]:
    hol: dict[dt.date, str] = {}
    ny = dt.date(year, 1, 1)
    if ny.weekday() == 6:
        hol[ny + DAY] = "New Year's Day (observed)"
    elif ny.weekday() < 5:
        hol[ny] = "New Year's Day"
    # when Jan 1 is a Saturday the NYSE stays open on Friday Dec 31 (end of the accounting year)
    hol[nth_weekday(year, 1, 0, 3)] = "Martin Luther King Jr. Day"
    hol[nth_weekday(year, 2, 0, 3)] = "Washington's Birthday"
    hol[easter(year) - 2 * DAY] = "Good Friday"
    hol[last_weekday(year, 5, 0)] = "Memorial Day"
    if year >= 2022:
        j = dt.date(year, 6, 19)
        hol[_observed(j)] = "Juneteenth" + (" (observed)" if _observed(j) != j else "")
    j = dt.date(year, 7, 4)
    hol[_observed(j)] = "Independence Day" + (" (observed)" if _observed(j) != j else "")
    hol[nth_weekday(year, 9, 0, 1)] = "Labor Day"
    hol[nth_weekday(year, 11, 3, 4)] = "Thanksgiving Day"
    x = dt.date(year, 12, 25)
    hol[_observed(x)] = "Christmas Day" + (" (observed)" if _observed(x) != x else "")
    return hol


def nyse_early_closes(year: int) -> dict[dt.date, str]:
    """1 p.m. ET closes: the day after Thanksgiving, and July 3 and December 24 when they fall Monday to Thursday."""
    out = {nth_weekday(year, 11, 3, 4) + DAY: "Day after Thanksgiving"}
    for d, name in ((dt.date(year, 7, 3), "Day before Independence Day"), (dt.date(year, 12, 24), "Christmas Eve")):
        if d.weekday() < 4:
            out[d] = name
    return out


def is_trading_day(d: dt.date) -> bool:
    return d.weekday() < 5 and d not in nyse_holidays(d.year)


def options_expiration(year: int, month: int) -> dt.date:
    """Third Friday of the month, or the trading day before it when that Friday is a holiday."""
    d = nth_weekday(year, month, 4, 3)
    while not is_trading_day(d):
        d -= DAY
    return d


def market_events(start: dt.date, end: dt.date) -> list[dict]:
    """Holidays, early closes and expiration days between two dates, as plain dicts."""
    out = []
    for y in range(start.year, end.year + 1):
        for d, name in nyse_holidays(y).items():
            out.append({"date": d, "time": None, "title": f"US stock market closed: {name}", "importance": 2,
                        "note": "NYSE and Nasdaq are closed. The bond market usually closes too."})
        for d, name in nyse_early_closes(y).items():
            out.append({"date": d, "time": "13:00", "title": f"Early close at 1 p.m. ET: {name}", "importance": 1,
                        "note": "NYSE and Nasdaq close early; bond trading usually ends at 2 p.m. ET."})
        for m in range(1, 13):
            d = options_expiration(y, m)
            if m % 3 == 0:
                out.append({"date": d, "time": "16:00", "title": "Quarterly options and futures expiration; S&P index changes take effect",
                            "importance": 2, "note": "Stock options, index options and index futures expire together, and S&P Dow Jones "
                            "index changes take effect after the close. Trading volume is usually heavy."})
            else:
                out.append({"date": d, "time": "16:00", "title": "Monthly options expiration", "importance": 1,
                            "note": "Standard monthly stock and index options expire."})
    return [e for e in out if start <= e["date"] <= end]


# ---------------------------------------------------------------- clocks abroad

def eu_summer_time(d: dt.date) -> bool:
    """EU and UK summer time: last Sunday of March to last Sunday of October."""
    return last_weekday(d.year, 3, 6) <= d < last_weekday(d.year, 10, 6)


def local_to_utc(d: dt.date, hh: int, mm: int, zone: str) -> dt.datetime:
    off = {"CET": 2 if eu_summer_time(d) else 1, "UK": 1 if eu_summer_time(d) else 0, "JST": 9}[zone]
    return dt.datetime(d.year, d.month, d.day, hh, mm, tzinfo=dt.timezone.utc) - dt.timedelta(hours=off)
