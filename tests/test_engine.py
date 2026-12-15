"""Tests for the parsers and calculations. Standard library only:

    python -m unittest discover -s tests -v      (pytest also runs these)
"""
from __future__ import annotations

import datetime as dt
import os
import shutil
import tempfile
import unittest
from unittest import mock
from pathlib import Path

from engine import build, compute as C, events, newsproc, scoreboard, sources
from engine.util import Cache, FetchError, Health, et_offset, et_to_utc, iso, utcnow

UTC = dt.timezone.utc


def monthly(start: str, values: list[float], skip: set[str] = frozenset()) -> list[list]:
    """Monthly rows from a start month; months in `skip` (YYYY-MM) are left out, like a missed release."""
    y, m = int(start[:4]), int(start[5:7])
    rows = []
    for v in values:
        key = f"{y:04d}-{m:02d}"
        if key not in skip:
            rows.append([f"{key}-01", v])
        m += 1
        if m == 13:
            y, m = y + 1, 1
    return rows


class TimeTests(unittest.TestCase):
    def test_daylight_saving_edges(self):
        self.assertEqual(et_offset(dt.datetime(2026, 3, 8, 6, 59, tzinfo=UTC)), -5)
        self.assertEqual(et_offset(dt.datetime(2026, 3, 8, 7, 0, tzinfo=UTC)), -4)
        self.assertEqual(et_offset(dt.datetime(2026, 11, 1, 5, 59, tzinfo=UTC)), -4)
        self.assertEqual(et_offset(dt.datetime(2026, 11, 1, 6, 0, tzinfo=UTC)), -5)

    def test_eastern_wall_clock_to_utc(self):
        self.assertEqual(iso(et_to_utc(dt.date(2026, 12, 9), 14, 0)), "2026-12-09T19:00:00Z")
        self.assertEqual(iso(et_to_utc(dt.date(2026, 7, 1), 8, 30)), "2026-07-01T12:30:00Z")


class CacheTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.cache, self.health = Cache(self.dir), Health()

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_fetch_then_cached(self):
        calls = []
        fn = lambda: calls.append(1) or {"x": 1}  # noqa: E731
        self.assertEqual(self.cache.get_or_fetch("a/b", 60, fn, self.health, "src"), ({"x": 1}, False))
        self.assertEqual(self.cache.get_or_fetch("a/b", 60, fn, self.health, "src"), ({"x": 1}, False))
        self.assertEqual(len(calls), 1)

    def test_failure_keeps_last_good_copy_and_marks_it_stale(self):
        self.cache.get_or_fetch("k", 60, lambda: [1, 2], self.health, "src")

        def boom():
            raise OSError("network down")
        data, stale = self.cache.get_or_fetch("k", 60, boom, self.health, "src", force=True)
        self.assertEqual((data, stale), ([1, 2], True))
        data, stale = self.cache.get_or_fetch("never", 60, boom, self.health, "src2")
        self.assertEqual((data, stale), (None, True))
        rows = {r["source"]: r for r in self.health.summary()["sources"]}
        self.assertFalse(rows["src2"]["ok"])

    def test_a_failed_source_is_asked_again_only_after_a_pause(self):
        self.cache.get_or_fetch("p", 10, lambda: [1], self.health, "src")
        calls = []

        def boom():
            calls.append(1)
            raise OSError("HTTP 404")
        t0 = utcnow()
        with mock.patch("engine.util.utcnow", return_value=t0 + dt.timedelta(minutes=12)):
            self.assertEqual(self.cache.get_or_fetch("p", 10, boom, self.health, "src"), ([1], True))
        with mock.patch("engine.util.utcnow", return_value=t0 + dt.timedelta(minutes=14)):
            self.assertEqual(self.cache.get_or_fetch("p", 10, boom, self.health, "src"), ([1], True))
            self.assertEqual(len(calls), 1)  # 2 minutes after the failure: the last good copy, no new request
        with mock.patch("engine.util.utcnow", return_value=t0 + dt.timedelta(minutes=18)):
            self.assertEqual(self.cache.get_or_fetch("p", 10, lambda: [2], self.health, "src"), ([2], False))
        self.assertNotIn("tried", self.cache.load("p"))  # a success clears the failure

    def test_many_part_source_counts_a_few_misses_as_partial(self):
        h = Health()
        for i in range(8):
            h.record("feeds", i != 0, 10)  # 1 of 8 parts failed
        for i in range(4):
            h.record("fred", i >= 2, 10)  # 2 of 4 parts failed
        s = h.summary()
        rows = {r["source"]: r for r in s["sources"]}
        self.assertTrue(rows["feeds"]["ok"] and rows["feeds"]["partial"])
        self.assertFalse(rows["fred"]["ok"])
        self.assertEqual((s["ok"], s["partial"], s["failed"]), (1, 1, 1))


class ComputeTests(unittest.TestCase):
    def test_shift_months_clips_to_month_end(self):
        self.assertEqual(C.shift_months(dt.date(2026, 3, 31), 1), dt.date(2026, 2, 28))
        self.assertEqual(C.shift_months(dt.date(2026, 1, 15), 12), dt.date(2025, 1, 15))

    def test_yoy_needs_the_exact_base_month(self):
        rows = monthly("2024-09", [100 + i for i in range(27)], skip={"2025-10"})
        yoy = dict(C.pct_change_series(rows, "M", 12))
        self.assertNotIn("2026-10-01", yoy)  # its base month (Oct 2025) was never published
        self.assertAlmostEqual(yoy["2026-09-01"], (124 / 112 - 1) * 100)

    def test_annualized_rate(self):
        rows = monthly("2026-01", [100 * 1.01 ** i for i in range(10)])
        self.assertAlmostEqual(C.annualized(rows, 3), (1.01 ** 12 - 1) * 100, places=6)

    def test_percentile_and_extremes(self):
        rows = [[(dt.date(2020, 1, 1) + dt.timedelta(days=i)).isoformat(), float(i % 50)] for i in range(400)]
        rows.append(["2021-02-05", 99.0])
        self.assertEqual(C.percentile(rows), round((400 + 0.5) / 401 * 100, 1))  # the reading itself counts as half
        hi = C.extreme_since(rows, min_days=365)
        self.assertEqual(hi["kind"], "highest")

    def test_timestamps_before_1970(self):
        self.assertEqual(C.from_ts(-1325462400).date(), dt.date(1928, 1, 1))

    def test_fred_stats_flags_missing_base(self):
        from engine.config import Series
        s = Series("TEST", "Test index", "inflation", "index", "%", 1, 0, 1000)
        rows = monthly("2024-09", [100 + i for i in range(26)], skip={"2025-10"})
        out = C.fred_stats(s, rows, dt.date(2026, 11, 20), False)
        self.assertIsNone(out["value"])
        self.assertEqual(out["value_note"], "12-month base period missing")
        self.assertIsNotNone(out["ann3"])

    def test_market_stats(self):
        start = dt.date(2024, 1, 2)
        closes = [[(start + dt.timedelta(days=i)).isoformat(), 100 + i * 0.1] for i in range(900)]
        closes[-300][1] = 500.0  # a peak
        closes[-100][1] = 120.0  # the low since that peak
        rec = {"closes": closes, "price": 150.0, "time": None}
        m = C.market_stats("XYZ", rec, "ai")
        self.assertEqual(m["peak"], 500.0)
        self.assertAlmostEqual(m["off_peak"], -70.0)
        self.assertAlmostEqual(m["day"], (150 / closes[-2][1] - 1) * 100, places=2)
        self.assertEqual((m["low"], m["low_date"]), (120.0, closes[-100][0]))
        self.assertAlmostEqual(m["up_from_low"], 25.0)
        self.assertAlmostEqual(m["to_peak"], (500 / 150 - 1) * 100, places=2)

    def test_equal_weight_basket(self):
        a = [["2026-01-01", 10.0], ["2026-01-02", 20.0]]
        b = [["2026-01-01", 50.0], ["2026-01-02", 25.0]]
        out = C.basket({"A": {"_series": a}, "B": {"_series": b}}, ["A", "B"])
        self.assertEqual(out, [["2026-01-01", 100.0], ["2026-01-02", 125.0]])


class ParserTests(unittest.TestCase):
    def test_fred_csv_skips_missing(self):
        txt = "observation_date,DGS10\n2026-12-01,5.01\n2026-12-02,.\n2026-12-03,5.08\n"
        self.assertEqual(sources.parse_fred_csv(txt), [["2026-12-01", 5.01], ["2026-12-03", 5.08]])

    def test_fred_api_json_skips_missing(self):
        d = {"observations": [{"date": "2026-12-01", "value": "5.01"}, {"date": "2026-12-02", "value": "."},
                              {"date": "2026-12-03", "value": "5.08"}, {"value": "1"}]}
        self.assertEqual(sources.parse_fred_api(d), [["2026-12-01", 5.01], ["2026-12-03", 5.08]])
        self.assertEqual(sources.parse_fred_api({}), [])

    def test_fred_rows_uses_the_api_only_with_a_key(self):
        seen = []

        def fake_text(url, **kw):
            seen.append(("csv", url))
            return "observation_date,DGS10\n2026-12-01,5.01\n"

        def fake_json(url, **kw):
            seen.append(("api", url))
            return {"observations": [{"date": "2026-12-01", "value": "5.01"}]}
        key = "0123456789abcdef0123456789abcdef"
        with mock.patch.object(sources, "fetch_text", fake_text), mock.patch.object(sources, "fetch_json", fake_json):
            with mock.patch.dict("os.environ", {}, clear=False):
                os.environ.pop("MT_FRED_KEY", None)
                self.assertEqual(sources.fred_rows("DGS10", "2016-01-01"), [["2026-12-01", 5.01]])
            with mock.patch.dict("os.environ", {"MT_FRED_KEY": " " + key.upper() + " "}):
                self.assertEqual(sources.fred_rows("DGS10", "2016-01-01"), [["2026-12-01", 5.01]])
            with mock.patch.dict("os.environ", {"MT_FRED_KEY": "not-a-key"}):
                with self.assertRaises(FetchError) as e:
                    sources.fred_rows("DGS10")
                self.assertNotIn("not-a-key", str(e.exception))   # the setting itself is never echoed
        self.assertEqual(seen[0], ("csv", "https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS10&cosd=2016-01-01"))
        kind, url = seen[1]
        self.assertEqual(kind, "api")
        self.assertTrue(url.startswith("https://api.stlouisfed.org/fred/series/observations?"))
        self.assertIn("series_id=DGS10", url)
        self.assertIn("api_key=" + key, url)
        self.assertIn("observation_start=2016-01-01", url)
        self.assertEqual(len(seen), 2)                                # a malformed key sends nothing

    def test_cboe_csv(self):
        txt = "DATE,OPEN,HIGH,LOW,CLOSE\n12/03/2026,20,22,19,21.5\n12/04/2026,21,23,20,21.67\n"
        self.assertEqual(sources.parse_cboe_csv(txt, "2026-12-04"), [["2026-12-04", 21.67]])

    def test_treasury_curve(self):
        txt = 'Date,"1 Mo","10 Yr","30 Yr"\n12/03/2026,4.29,5.08,5.42\n12/02/2026,4.28,,5.40\n'
        out = sources.parse_treasury_curve(txt)
        self.assertEqual(out[0]["date"], "2026-12-02")
        self.assertNotIn("10 Yr", out[0]["y"])
        self.assertEqual(out[1]["y"]["10 Yr"], 5.08)

    def test_fdic_list(self):
        raw = ("Bank Name\xa0,City\xa0,State\xa0,Cert\xa0,Acquiring Institution\xa0,Closing Date\xa0,Fund\n"
               "Old Bank,Town,KS,1,Buyer,17-Jul-26,1\nNew Bank,City,IN,2,Other,27-Nov-26,2\n").encode("cp1252")
        out = sources.parse_fdic_list(raw)
        self.assertEqual([r["bank"] for r in out], ["New Bank", "Old Bank"])
        self.assertEqual(out[0]["closed"], "2026-11-27")

    def test_fomc_page(self):
        page = ("<h4>2026 FOMC Meetings</h4>"
                '<div class="fomc-meeting__month"><strong>December</strong></div><div class="fomc-meeting__date">8-9*</div>'
                '<div class="fomc-meeting__month"><strong>Oct/Nov</strong></div><div class="fomc-meeting__date">31-1</div>'
                "<h4>2025 FOMC Meetings</h4>")
        out = sources.parse_fomc(page)
        self.assertEqual(out[-1], {"start": "2026-12-08", "end": "2026-12-09", "sep": True})
        self.assertEqual(out[0]["end"], "2026-11-01")

    def test_ics_folding_and_utc_times(self):
        txt = ("BEGIN:VEVENT\r\nDTSTART:20261223T133000Z\r\nSUMMARY:Personal Income and Outlays\\, \r\n November 2026\r\nEND:VEVENT\r\n"
               "BEGIN:VEVENT\r\nDTSTART;VALUE=DATE:20261208\r\nSUMMARY:Trade\r\nEND:VEVENT\r\n")
        out = sources.parse_ics(txt)
        self.assertEqual(out[0], {"date": "2026-12-23", "time": "08:30", "title": "Personal Income and Outlays, November 2026"})
        self.assertIsNone(out[1]["time"])

    def test_rss_and_atom(self):
        rss = (b"<rss><channel><item><title><![CDATA[Fed holds &amp; signals hike]]></title><link>https://x.test/a</link>"
               b"<pubDate>Mon, 07 Dec 2026 13:00:00 GMT</pubDate><source url='https://y.test'>Example Wire</source></item></channel></rss>")
        it = sources.parse_feed(rss)[0]
        self.assertEqual((it["title"], it["time"], it["source"]), ("Fed holds & signals hike", "2026-12-07T13:00:00Z", "Example Wire"))
        atom = b'<feed><entry><title>Speech</title><link href="https://fed.test/s"/><updated>2026-12-07T08:00:00-05:00</updated></entry></feed>'
        self.assertEqual(sources.parse_feed(atom)[0]["time"], "2026-12-07T13:00:00Z")


class NewsTests(unittest.TestCase):
    def test_outlet_names(self):
        self.assertEqual(newsproc.outlet_name("WSJ"), "Wall Street Journal")
        self.assertEqual(newsproc.outlet_name("Bloomberg.com"), "Bloomberg")
        self.assertEqual(newsproc.outlet_name("Oil prices rise | OilPrice.com"), "OilPrice.com")
        self.assertEqual(newsproc.outlet_name("Euronext Markets: Real-time Stock Market Data | live"), "Euronext Markets")
        self.assertEqual(newsproc.outlet_name(None), "Unknown")

    def test_topics(self):
        self.assertNotIn("Credit", newsproc.topics("Bernstein Downgrades Micron as Memory Targets Cut"))
        self.assertIn("Credit", newsproc.topics("Moody's cuts CoreWeave debt rating deeper into junk"))
        self.assertIn("Energy", newsproc.topics("Michigan gas prices drop to lowest level since March"))

    def test_tone(self):
        self.assertLess(newsproc.tone("Stocks plunge as bank failure fears grow")["score"], 0)
        self.assertGreater(newsproc.tone("Chip stocks rally to record on strong demand")["score"], 0)

    def test_clusters_group_same_story_without_chaining(self):
        now = dt.datetime(2026, 12, 7, 18, tzinfo=UTC)

        def item(outlet, title, h):
            return {"outlet": outlet, "title": title, "link": f"https://{outlet}.test/{h}", "kind": "press", "feed": "t",
                    "time": iso(now - dt.timedelta(hours=h))}
        items = [
            item("a", "CoreWeave secures $8 billion financing to fund backlog through 2027", 5),
            item("b", "CoreWeave secures financing to fund backlog through 2027", 4),
            item("c", "CoreWeave lands $8 billion backlog financing through 2027", 3),
            item("d", "Micron shares slide after Bernstein downgrade on memory prices", 2),
            item("e", "Bernstein downgrade hits Micron as memory prices near peak", 1),
            item("f", "Oil prices pare gains as Middle East supply worries return", 1),
        ]
        cl = newsproc.cluster(items, now, 48)
        sizes = sorted((c["n_outlets"] for c in cl), reverse=True)
        self.assertEqual(sizes[0], 3)
        self.assertEqual(sum(sizes), 6)
        self.assertNotIn("f", next(c for c in cl if c["n_outlets"] == 3)["outlets"])


class CalendarTests(unittest.TestCase):
    def test_bea_titles(self):
        self.assertEqual(events.bea_event("GDP (Third Estimate), Industries, Corporate Profits, State GDP, and State Personal Income, 3rd Quarter 2026"),
                         ("GDP and corporate profits, Q3 2026 (third estimate)", 3))
        self.assertEqual(events.bea_event("GDP (Advance Estimate), 4th Quarter and Year 2026"), ("GDP, Q4 2026 (advance estimate)", 3))
        self.assertEqual(events.bea_event("Personal Income and Outlays, November 2026"), ("PCE inflation and spending, Nov 2026", 3))
        self.assertIsNone(events.bea_event("GDP by County and Personal Income by County, 2025"))

    def test_claims_move_off_thursday_holidays(self):
        days = events.claims_dates(dt.date(2026, 11, 16), weeks=3)
        self.assertEqual(days[1], dt.date(2026, 11, 25))  # Thanksgiving is Thursday Nov 26
        self.assertEqual(events.claims_dates(dt.date(2025, 12, 22), weeks=1)[0], dt.date(2025, 12, 24))


class ScoreAndFormatTests(unittest.TestCase):
    def test_bands_and_levels(self):
        self.assertEqual(scoreboard.band_up(2.7, scoreboard.INFL), 55)
        self.assertEqual(scoreboard.band_down(-45, scoreboard.DD), 95)
        self.assertEqual(scoreboard.band_down(-3, scoreboard.DD), 10)
        self.assertEqual([scoreboard.level(x) for x in (80, 60, 45, 10)], ["Severe", "Elevated", "Watch", "Calm"])

    def test_ordinals(self):
        self.assertEqual([build.ordinal(x) for x in (1, 2, 3, 4, 11, 12, 13, 21, 93, 100, 111, 112)],
                         ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "93rd", "100th", "111th", "112th"])

    def test_last_policy_move(self):
        rows = [["2025-12-09", 4.0], ["2025-12-10", 3.75], ["2026-09-16", 3.75], ["2026-09-17", 4.0], ["2026-12-07", 4.0]]
        self.assertEqual(build.last_move(rows), ("2026-09-17", 0.25))
        self.assertIsNone(build.last_move([["2026-01-01", 1.0], ["2026-01-02", 1.0]]))

    def test_number_text_uses_true_minus(self):
        self.assertEqual(build.num(-6, 0, True, "k"), "−6k")
        self.assertEqual(build.num(None), "n/a")


if __name__ == "__main__":
    unittest.main()
