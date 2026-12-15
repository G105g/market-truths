"""Tests for dates set by fixed rules (market holidays, expirations, clocks abroad), earnings estimates and the
event calendar. Standard library only."""
from __future__ import annotations

import datetime as dt
import unittest
from unittest import mock

from engine import config, earnings, events, marketcal

D = dt.date

# three made-up companies, so the tests do not depend on the real watch list
EARN = [
    ("AAA", "Alpha", ["leader"], "after", [(2, 20, 2), (5, 20, 2), (8, 20, 2), (11, 19, 2)], "https://example.org/a"),
    ("BBB", "Beta", ["ai"], "before", [(1, 27, 1)], "https://example.org/b"),
    ("CCC", "Gamma", ["ai"], None, [], "https://example.org/c"),
]
CONF = {"BBB": {"date": "2026-12-15", "timing": "after", "source": "Beta press release", "url": "https://example.org/b/pr",
                "checked": "2026-12-09"}}
SEC = {"companies": [{"ticker": "AAA", "filings": [
    {"form": "8-K", "items": "2.02,9.01", "date": "2025-11-19"},
    {"form": "8-K", "items": "2.02", "date": "2026-02-18"},
    {"form": "8-K", "items": "5.02", "date": "2026-03-02"},   # an officer change, not results
    {"form": "8-K", "items": "2.02", "date": "2026-05-20"},
    {"form": "10-Q", "items": "", "date": "2026-06-01"},
    {"form": "8-K", "items": "2.02", "date": "2026-08-19"},
    {"form": "8-K/A", "items": "2.02", "date": "2026-11-18"},
]}]}


def patched(fn):
    """Run a test with the made-up watch list in place of the real one."""
    fn = mock.patch.object(config, "EARNINGS", EARN)(fn)
    fn = mock.patch.object(config, "EARNINGS_CONFIRMED", CONF)(fn)
    return mock.patch.object(config, "MEGA_CAPS", {"AAA"})(fn)


class MarketCalendarTests(unittest.TestCase):
    def test_easter(self):
        self.assertEqual(marketcal.easter(2024), D(2024, 3, 31))
        self.assertEqual(marketcal.easter(2026), D(2026, 4, 5))
        self.assertEqual(marketcal.easter(2027), D(2027, 3, 28))

    def test_holidays_move_off_weekends(self):
        h = marketcal.nyse_holidays(2027)
        self.assertEqual(h[D(2027, 1, 1)], "New Year's Day")
        self.assertEqual(h[D(2027, 1, 18)], "Martin Luther King Jr. Day")
        self.assertEqual(h[D(2027, 2, 15)], "Washington's Birthday")
        self.assertEqual(h[D(2027, 3, 26)], "Good Friday")
        self.assertEqual(h[D(2027, 5, 31)], "Memorial Day")
        self.assertEqual(h[D(2027, 6, 18)], "Juneteenth (observed)")          # June 19 is a Saturday
        self.assertEqual(h[D(2027, 7, 5)], "Independence Day (observed)")     # July 4 is a Sunday
        self.assertEqual(h[D(2027, 9, 6)], "Labor Day")
        self.assertEqual(h[D(2027, 11, 25)], "Thanksgiving Day")
        self.assertEqual(h[D(2027, 12, 24)], "Christmas Day (observed)")      # December 25 is a Saturday
        self.assertEqual(len(h), 10)
        # January 1, 2028 is a Saturday: no Friday holiday, since December 31 ends the accounting year
        self.assertNotIn(D(2027, 12, 31), h)
        self.assertEqual(len(marketcal.nyse_holidays(2028)), 9)
        self.assertNotIn(D(2021, 6, 18), marketcal.nyse_holidays(2021))  # Juneteenth only from 2022

    def test_early_closes(self):
        self.assertEqual(sorted(marketcal.nyse_early_closes(2026)), [D(2026, 11, 27), D(2026, 12, 24)])  # July 3 is the holiday
        self.assertIn(D(2025, 7, 3), marketcal.nyse_early_closes(2025))

    def test_expirations_skip_holidays(self):
        self.assertEqual(marketcal.options_expiration(2026, 12), D(2026, 12, 18))
        self.assertEqual(marketcal.options_expiration(2025, 4), D(2025, 4, 17))  # third Friday was Good Friday
        self.assertFalse(marketcal.is_trading_day(D(2025, 4, 18)))
        self.assertTrue(marketcal.is_trading_day(D(2026, 12, 9)))
        self.assertFalse(marketcal.is_trading_day(D(2026, 12, 12)))

    def test_market_events_in_range(self):
        ev = marketcal.market_events(D(2026, 12, 1), D(2026, 12, 31))
        titles = {(e["date"], e["title"]) for e in ev}
        self.assertIn((D(2026, 12, 18), "Quarterly options and futures expiration; S&P index changes take effect"), titles)
        self.assertIn((D(2026, 12, 24), "Early close at 1 p.m. ET: Christmas Eve"), titles)
        self.assertIn((D(2026, 12, 25), "US stock market closed: Christmas Day"), titles)
        self.assertTrue(all(D(2026, 12, 1) <= e["date"] <= D(2026, 12, 31) for e in ev))
        self.assertEqual(len(ev), 3)

    def test_clocks_abroad(self):
        self.assertFalse(marketcal.eu_summer_time(D(2026, 3, 28)))
        self.assertTrue(marketcal.eu_summer_time(D(2026, 3, 29)))
        self.assertTrue(marketcal.eu_summer_time(D(2026, 10, 24)))
        self.assertFalse(marketcal.eu_summer_time(D(2026, 10, 25)))
        utc = dt.timezone.utc
        self.assertEqual(marketcal.local_to_utc(D(2026, 12, 17), 14, 15, "CET"), dt.datetime(2026, 12, 17, 13, 15, tzinfo=utc))
        self.assertEqual(marketcal.local_to_utc(D(2026, 7, 23), 14, 15, "CET"), dt.datetime(2026, 7, 23, 12, 15, tzinfo=utc))
        self.assertEqual(marketcal.local_to_utc(D(2026, 12, 17), 12, 0, "UK"), dt.datetime(2026, 12, 17, 12, 0, tzinfo=utc))
        self.assertEqual(marketcal.local_to_utc(D(2026, 12, 18), 12, 0, "JST"), dt.datetime(2026, 12, 18, 3, 0, tzinfo=utc))


class EarningsTests(unittest.TestCase):
    def test_nearest_weekday(self):
        self.assertEqual(earnings.nearest_weekday(D(2026, 12, 12), None), D(2026, 12, 14))   # Saturday -> Monday
        self.assertEqual(earnings.nearest_weekday(D(2026, 12, 13), None), D(2026, 12, 14))   # Sunday -> Monday
        self.assertEqual(earnings.nearest_weekday(D(2026, 12, 9), None), D(2026, 12, 9))
        self.assertEqual(earnings.nearest_weekday(D(2027, 1, 27), 2), D(2027, 1, 27))        # already a Wednesday
        self.assertEqual(earnings.nearest_weekday(D(2027, 1, 30), 2), D(2027, 1, 27))        # Saturday -> the Wednesday before
        self.assertEqual(earnings.nearest_weekday(D(2027, 1, 25), 2), D(2027, 1, 27))        # Monday -> the Wednesday after

    def test_sec_report_dates_keep_results_filings_only(self):
        got = earnings.sec_report_dates(SEC)["AAA"]
        self.assertEqual([d.isoformat() for d in got], ["2025-11-19", "2026-02-18", "2026-05-20", "2026-08-19", "2026-11-18"])
        self.assertEqual(earnings.sec_report_dates({}), {})

    @patched
    def test_plan_without_filings(self):
        rows = {r["sym"]: r for r in earnings.plan(D(2026, 12, 9))}
        b = rows["BBB"]
        self.assertEqual((b["next"], b["basis"], b["timing"]), ("2026-12-15", "confirmed", "after"))
        self.assertEqual(b["source_url"], "https://example.org/b/pr")
        a = rows["AAA"]
        # usual week: February 20, 2027 is a Saturday, so the nearest Wednesday, February 17
        self.assertEqual((a["next"], a["basis"], a["last"]), ("2027-02-17", "usual", None))
        c = rows["CCC"]
        self.assertEqual((c["next"], c["basis"]), (None, None))
        self.assertEqual([r["sym"] for r in earnings.plan(D(2026, 12, 9))], ["BBB", "AAA", "CCC"])

    @patched
    def test_plan_with_filings_steps_a_year_from_the_same_report(self):
        rows = {r["sym"]: r for r in earnings.plan(D(2026, 12, 9), SEC)}
        a = rows["AAA"]
        self.assertEqual((a["last"], a["last_from"]), ("2026-11-18", "sec"))
        self.assertEqual((a["next"], a["basis"]), ("2027-02-17", "last_year"))   # Feb 18, 2026 + 364 days

    @patched
    def test_an_estimate_stays_three_days_then_moves_on(self):
        a = {r["sym"]: r for r in earnings.plan(D(2027, 2, 19))}["AAA"]
        self.assertEqual(a["next"], "2027-02-17")
        a = {r["sym"]: r for r in earnings.plan(D(2027, 2, 21))}["AAA"]
        self.assertEqual(a["next"], "2027-05-19")   # May 20, 2027 is a Thursday; the nearest Wednesday is May 19

    @patched
    def test_calendar_events(self):
        ev = earnings.calendar_events(earnings.plan(D(2026, 12, 9), SEC))
        by = {(e["sym"], e["date"]): e for e in ev}
        past = by[("AAA", "2026-11-18")]
        self.assertEqual((past["est"], past["importance"], past["note"], past["source"]), (False, 3, "Reported", "SEC filing"))
        nxt = by[("AAA", "2027-02-17")]
        self.assertTrue(nxt["est"])
        self.assertEqual(nxt["importance"], 1)                      # estimates never count as major
        self.assertEqual(nxt["title"], "Alpha earnings (AAA)")      # the flag, not the title, marks an estimate
        self.assertTrue(nxt["note"].startswith("Estimate: one year after"))
        conf = by[("BBB", "2026-12-15")]
        self.assertEqual((conf["est"], conf["importance"], conf["when_text"]), (False, 2, "After the close"))
        self.assertEqual(conf["note"], "Date announced by the company; checked 2026-12-09")
        self.assertNotIn("CCC", {e["sym"] for e in ev})

    @patched
    def test_later_events_fill_the_year_with_labeled_estimates(self):
        rows = earnings.plan(D(2026, 12, 9), SEC)
        later = earnings.later_events(rows, D(2027, 12, 31))
        by = {}
        for e in later:
            by.setdefault(e["sym"], []).append(e["date"])
        # Alpha's next report (Feb 17) is not repeated; the later quarters fall on its usual Wednesdays
        self.assertEqual(by["AAA"], ["2027-05-19", "2027-08-18", "2027-11-17"])
        self.assertEqual(by["BBB"], ["2027-01-26"])
        self.assertNotIn("CCC", by)                                  # no usual weeks: nothing is guessed
        self.assertTrue(all(e["est"] and e["importance"] == 1 and e["note"] == earnings.LATER_TEXT for e in later))
        self.assertEqual(earnings.later_events(rows, D(2027, 6, 1)), [e for e in later if e["date"] <= "2027-06-01"])


class CalendarTests(unittest.TestCase):
    @patched
    def test_build_calendar(self):
        today = D(2026, 12, 9)
        rows = earnings.plan(today, SEC)
        auctions = {"upcoming": [{"date": "2026-12-10", "time_et": "13:00", "kind": "Bond", "title": "30-year bond (reopening)",
                                  "amount": 22e9}]}
        ev = events.build_calendar([{"start": "2026-12-08", "end": "2026-12-09", "sep": True}], [], today,
                                   auctions=auctions, earn_rows=rows)
        by = {(e["date"], e["title"]): e for e in ev}
        fed = by[("2026-12-09", "Fed rate decision with new projections")]
        self.assertEqual((fed["kind"], fed["importance"], fed["time_et"], fed["utc"]), ("fed", 3, "14:00", "2026-12-09T19:00:00Z"))
        self.assertIn(("2026-12-30", "Fed meeting minutes"), by)                     # three weeks after the decision
        self.assertNotIn(("2026-11-25", "Beige Book (Fed survey of regional business conditions)"), by)  # before the window
        auc = by[("2026-12-10", "Treasury auction: 30-year bond (reopening)")]
        self.assertEqual((auc["kind"], auc["importance"], auc["note"]), ("auction", 2, "$22 billion offered"))
        self.assertEqual(by[("2026-12-25", "US stock market closed: Christmas Day")]["kind"], "market")
        self.assertEqual(by[("2026-12-15", "Beta earnings (BBB)")]["when_text"], "After the close")
        self.assertTrue(by[("2027-02-17", "Alpha earnings (AAA)")]["est"])
        # sorted by day, then time, and no event twice
        keys = [(e["date"], e["time_et"] or "99:99") for e in ev]
        self.assertEqual(keys, sorted(keys))
        self.assertEqual(len(by), len(ev))
        self.assertTrue(all(D(2026, 11, 29) <= D.fromisoformat(e["date"]) <= D(2027, 4, 8) for e in ev))

    @patched
    def test_year_calendar(self):
        today = D(2026, 12, 9)
        rows = earnings.plan(today, SEC)
        start, end = D(2026, 1, 1), D(2027, 12, 31)
        fomc = [{"start": "2026-01-27", "end": "2026-01-28", "sep": False}, {"start": "2027-11-16", "end": "2027-11-17", "sep": True}]
        ev = events.build_calendar(fomc, [], today, past_days=(today - start).days, ahead_days=(end - today).days,
                                   earn_rows=rows, later_earnings=True)
        titles = {(e["date"], e["title"]) for e in ev}
        self.assertIn(("2026-01-28", "Fed rate decision"), titles)                        # past meetings this year
        self.assertIn(("2027-11-17", "Fed rate decision with new projections"), titles)   # and next year's
        self.assertIn(("2027-11-25", "US stock market closed: Thanksgiving Day"), titles)
        self.assertIn(("2027-08-18", "Alpha earnings (AAA)"), titles)                     # a later quarter, estimated
        self.assertTrue(all(start <= D.fromisoformat(e["date"]) <= end for e in ev))
        # the four-month calendar does not guess later quarters
        short = events.build_calendar(fomc, [], today, earn_rows=rows)
        self.assertIn(("2027-01-26", "Beta earnings (BBB)"), titles)
        self.assertNotIn(("2027-01-26", "Beta earnings (BBB)"), {(e["date"], e["title"]) for e in short})   # inside its window
        self.assertFalse(any(e["note"] == earnings.LATER_TEXT for e in short))


if __name__ == "__main__":
    unittest.main()
