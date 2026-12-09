"""How often to refresh: fast while US stocks trade, slower around the session, slowest at night.

The Windows program refreshes at the reader's chosen pace while the market is open. The cloud copy
(the phone app) runs on GitHub's schedule, whose shortest step is five minutes.
"""
from __future__ import annotations

import datetime as dt

from .marketcal import nyse_early_closes, nyse_holidays
from .util import to_et

OPEN, DAY, QUIET = "open", "day", "quiet"
CHOICES = (1, 2, 5, 15, 30, 60)  # minutes offered in the program's settings
DEFAULT = 1


def phase(now: dt.datetime) -> str:
    """OPEN from 9:25 a.m. ET until 15 minutes after the closing bell on trading days. DAY for the
    rest of 4 a.m. to 8 p.m. ET on weekdays: early economic releases, after-hours news, Asian markets.
    QUIET at night, at weekends and on market holidays."""
    et = to_et(now)
    d = et.date()
    if et.weekday() >= 5 or d in nyse_holidays(d.year):
        return QUIET
    mins = et.hour * 60 + et.minute
    close = 13 * 60 if d in nyse_early_closes(d.year) else 16 * 60
    if 9 * 60 + 25 <= mins < close + 15:
        return OPEN
    if 4 * 60 <= mins < 20 * 60:
        return DAY
    return QUIET


def program_every(choice: float, now: dt.datetime) -> float:
    """Minutes between the Windows program's refreshes right now: the chosen pace while the market is
    open, at least 5 minutes around the session and at least 15 at night and at weekends."""
    try:
        choice = float(choice)
    except (TypeError, ValueError):
        choice = DEFAULT
    choice = min(24 * 60.0, max(1.0, choice))
    p = phase(now)
    return choice if p == OPEN else max(choice, 5.0) if p == DAY else max(choice, 15.0)


def program_next(choice: float, now: dt.datetime) -> float:
    """Minutes until the program's next refresh after one now: the pace can slow down in between
    (at 8 p.m. ET, say), and pages use this to tell late data from data that is simply not due."""
    for m in range(1, 24 * 60 + 1):
        if m >= program_every(choice, now + dt.timedelta(minutes=m)):
            return float(m)
    return 24 * 60.0


def cloud_slot(t: dt.datetime) -> bool:
    """True at the minutes (UTC) the cloud refresh is scheduled in .github/workflows/refresh.yml; keep the two
    in step: every 5 minutes from 12:02 to 21:57 on weekdays, at 7 past other weekday hours, and at 7 past
    every third hour at weekends. GitHub often starts a scheduled run a few minutes late."""
    t = t.astimezone(dt.timezone.utc)
    if t.weekday() < 5:
        return t.minute % 5 == 2 if 12 <= t.hour <= 21 else t.minute == 7
    return t.minute == 7 and t.hour % 3 == 0


def _slots(now: dt.datetime, step: int):
    t = now.astimezone(dt.timezone.utc).replace(second=0, microsecond=0)
    for _ in range(6 * 60):
        if cloud_slot(t):
            yield t
        t += dt.timedelta(minutes=step)


def cloud_every(now: dt.datetime) -> float:
    """Minutes between the scheduled slot of the run under way and the slot before it."""
    back = _slots(now, -1)
    s0 = next(back, None)
    s1 = next((t for t in back if t < s0), None) if s0 else None
    return (s0 - s1).total_seconds() / 60 if s0 and s1 else 60.0


def cloud_next(now: dt.datetime) -> float:
    """Minutes from now to the next scheduled cloud run."""
    nxt = next((t for t in _slots(now + dt.timedelta(minutes=1), 1)), None)
    return max(1.0, (nxt - now).total_seconds() / 60) if nxt else 180.0


def live_ttl(every: float) -> float:
    """Minutes a copy of live prices and yields stays usable: a little under the pace, so every refresh
    fetches new ones, and never more than 15 minutes."""
    return min(15.0, max(0.5, every * 0.8))


def slow_ttl(every: float) -> float:
    """Five-day and one-month yield bars: every 5 minutes at most (today's daily bar follows the live one)."""
    return min(15.0, max(5.0, every * 0.8))


def news_ttl(every: float) -> float:
    """News feeds: every 4 to 5 minutes at the fastest, to stay polite to 40 publishers; 25 at the slowest."""
    return min(25.0, max(4.0, every * 0.8))
