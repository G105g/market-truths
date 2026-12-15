import datetime as dt
import shutil
import tempfile
import unittest
from pathlib import Path

from engine import weekly


def sample_latest():
    return {
        "meta": {"pages_url": "https://example.org/mt/"},
        "markets": {
            "^GSPC": {"sym": "^GSPC", "name": "S&P 500", "group": "index", "type": "INDEX", "currency": "USD", "price": 7230.66,
                      "w1": -2.3, "m1": -2.0, "ytd": 5.6, "off_peak": -7.5, "peak_date": "2026-10-06"},
            "^TNX": {"sym": "^TNX", "name": "10-year yield", "group": "rate", "type": "INDEX", "price": 4.98, "w1": -1.4},
            "EVIL": {"sym": "EVIL", "name": "<script>alert(1)</script>", "group": "ai", "type": "EQUITY", "currency": "USD",
                     "price": 10.0, "w1": 3.0, "off_peak": -50.0, "to_peak": 100.0, "y1": None},
        },
        "score": {"overall": 68, "overall_4w": 64, "levels": [{"min": 0, "name": "Calm"}, {"min": 60, "name": "Elevated"}],
                  "pillars": [{"key": "ai", "title": "AI ecosystem", "score": 90, "level": "Severe", "score_4w": 90}]},
        "tiles": [{"label": "Core PCE inflation", "value": "3.3%", "sub": "Sep: 3.1%", "date": "2026-10-01"}],
        "calendar": [{"date": "2026-12-09", "time_et": "14:00", "title": "Fed rate decision", "kind": "fed", "importance": 3},
                     {"date": "2026-12-15", "time_et": "08:30", "title": "Producer Price Index", "kind": "data", "importance": 2}],
        "tone": {"days": [{"date": "2026-12-08", "headlines": 996, "neg_share": 23.6, "pos_share": 8.1, "net": -15.5}]},
        "health": {"ok": 13, "failed": 0, "partial": 1, "sources": [], "checks": [{"ok": True}]},
    }


class WeeklyTests(unittest.TestCase):
    def test_period_is_last_full_week_on_weekends(self):
        self.assertEqual(weekly.period(dt.date(2026, 12, 12)), (dt.date(2026, 12, 7), dt.date(2026, 12, 11)))
        self.assertEqual(weekly.period(dt.date(2026, 12, 13)), (dt.date(2026, 12, 7), dt.date(2026, 12, 11)))
        self.assertEqual(weekly.period(dt.date(2026, 12, 8)), (dt.date(2026, 12, 2), dt.date(2026, 12, 8)))

    def test_span_labels(self):
        self.assertEqual(weekly.span_label(dt.date(2026, 12, 7), dt.date(2026, 12, 11)), "December 7–11, 2026")
        self.assertEqual(weekly.span_label(dt.date(2026, 11, 30), dt.date(2026, 12, 4)), "November 30–December 4, 2026")
        self.assertEqual(weekly.span_label(dt.date(2026, 12, 28), dt.date(2027, 1, 1)), "December 28, 2026–January 1, 2027")

    def test_signed_drops_the_sign_at_zero(self):
        self.assertEqual(weekly.signed(-0.02), "0.0")
        self.assertEqual(weekly.signed(-1.26), "−1.3")
        self.assertEqual(weekly.signed(4, 0), "+4")
        self.assertEqual(weekly.pct(0.04), "0.0%")
        self.assertIn("–", weekly.chg(-0.01))  # flat, not a down arrow

    def test_yield_moves_in_basis_points(self):
        self.assertIn("−7 bp", weekly.week_change({"group": "rate", "price": 4.98, "w1": -1.4}))

    def test_report_page(self):
        now = dt.datetime(2026, 12, 12, 14, 5, tzinfo=dt.timezone.utc)
        page, entry = weekly.build_html(sample_latest(), None, {}, None, now, dt.date(2026, 12, 12))
        self.assertEqual(entry["week_end"], "2026-12-11")
        self.assertEqual(entry["title"], "Week in Review: December 7–11, 2026")
        self.assertIn("<h1>December 7–11, 2026</h1>", page)
        self.assertIn("No AI wrote this report", page)
        self.assertIn("no bull or bear case", page)
        for word in ("Headwinds", "headwinds", "Leans", "Odds from history", "Month radar"):  # facts only
            self.assertNotIn(word, page)
        self.assertIn("Producer Price Index", page)  # next week's calendar
        self.assertNotIn("<script>alert", page)  # names from data are escaped
        self.assertIn("&lt;script&gt;", page)
        self.assertNotIn("vs 1 week", page)  # no week-old snapshot yet

    def test_coming_up_keeps_notable_events_and_lists_tracked_earnings(self):
        L = sample_latest()
        L["calendar"] += [
            {"date": "2026-12-17", "time_et": "08:30", "title": "Weekly jobless claims", "kind": "data", "importance": 1},
            {"date": "2026-12-14", "time_et": None, "title": "Oracle earnings (ORCL)", "kind": "earnings", "importance": 2,
             "when_text": "After the close", "est": False},
            {"date": "2026-12-17", "time_et": None, "title": "Micron earnings (MU)", "kind": "earnings", "importance": 1,
             "when_text": "After the close", "est": True},
            {"date": "2027-01-08", "time_et": None, "title": "Later earnings (LATE)", "kind": "earnings", "importance": 2, "est": True},
        ]
        now = dt.datetime(2026, 12, 12, 14, 5, tzinfo=dt.timezone.utc)
        page, _ = weekly.build_html(L, None, {}, None, now, dt.date(2026, 12, 12))
        self.assertNotIn("Weekly jobless claims", page)          # minor events stay off the list
        self.assertIn("After the close", page)                   # earnings show when in the day they come
        self.assertIn("Earnings from the companies this report tracks:", page)
        self.assertIn("Oracle earnings (ORCL) (Dec 14)", page)
        self.assertIn("Micron earnings (MU) (Dec 17, estimated)", page)
        self.assertNotIn("Later earnings", page)                 # beyond the nine days ahead
        self.assertNotIn("(estimated date) (estimated date)", page)

    def test_official_figures_released_in_the_week(self):
        from engine.util import Cache
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, tmp, True)
        cache = Cache(str(tmp))
        cache.save("state/lastdates", {"CPIAUCSL": {"date": "2026-11-01", "seen": "2026-12-10T13:31:00Z"},
                                       "DGS10": {"date": "2026-12-11", "seen": "2026-12-11T21:00:00Z"},   # daily: left out
                                       "PAYEMS": {"date": "2026-10-01", "seen": "2026-11-20T13:31:00Z"}})  # before the week
        L = sample_latest()
        L["series"] = {
            "CPIAUCSL": {"id": "CPIAUCSL", "name": "CPI, all items", "freq": "M", "date": "2026-11-01", "value": 3.1, "prev": 3.0,
                         "unit": "%", "dp": 1, "display": "yoy"},
            "DGS10": {"id": "DGS10", "name": "10-year Treasury yield", "freq": "D", "date": "2026-12-11", "value": 4.9, "unit": "%",
                      "dp": 2, "display": "level"},
            "PAYEMS": {"id": "PAYEMS", "name": "Nonfarm payrolls", "freq": "M", "date": "2026-10-01", "value": -6, "unit": "k", "dp": 0,
                       "display": "change"},
        }
        now = dt.datetime(2026, 12, 12, 14, 5, tzinfo=dt.timezone.utc)
        page, _ = weekly.build_html(L, None, {}, cache, now, dt.date(2026, 12, 12))
        self.assertIn("Official figures released", page)
        self.assertIn("3.1% from a year earlier", page)
        self.assertIn("Nov 2026", page)
        self.assertNotIn("10-year Treasury yield</td>", page)
        self.assertNotIn("Nonfarm payrolls", page)
        self.assertEqual(weekly.reading(-6, {"unit": "k", "dp": 0, "display": "change"}), "\u22126k from the month before")
        self.assertEqual(weekly.reading(6.54, {"unit": "$T", "dp": 2, "display": "level"}), "$6.54T")
        self.assertEqual(weekly.reading(1.25, {"unit": "pt", "dp": 2, "display": "level"}), "1.25 pt")

    def test_rolling_report_keeps_latest_and_weekend_final(self):
        import json
        data, out = Path(tempfile.mkdtemp()), Path(tempfile.mkdtemp())
        try:
            (data / "latest.json").write_text(json.dumps(sample_latest()), encoding="utf-8")
            e = weekly.run(data, None, out, pdf=False, today=dt.date(2026, 12, 15), rolling=True)  # a Tuesday
            self.assertEqual(e["html"], "latest.html")
            self.assertTrue(e["so_far"])
            idx = json.loads((out / "index.json").read_text(encoding="utf-8"))
            self.assertEqual(idx["latest"]["week_end"], "2026-12-15")
            self.assertEqual(idx["reports"], [])                       # no final copy on a weekday
            self.assertIn("the seven days to Tuesday, updated daily", (out / "latest.html").read_text(encoding="utf-8"))
            weekly.run(data, None, out, pdf=False, today=dt.date(2026, 12, 19), rolling=True)  # Saturday
            idx = json.loads((out / "index.json").read_text(encoding="utf-8"))
            self.assertEqual([r["html"] for r in idx["reports"]], ["2026-12-18.html"])
            self.assertEqual(idx["latest"]["week_end"], "2026-12-18")
            self.assertTrue((out / "2026-12-18.html").exists())
            weekly.run(data, None, out, pdf=False, today=dt.date(2026, 12, 19))  # the Saturday cloud job keeps the latest
            self.assertEqual(json.loads((out / "index.json").read_text(encoding="utf-8"))["latest"]["html"], "latest.html")
        finally:
            shutil.rmtree(data, ignore_errors=True)
            shutil.rmtree(out, ignore_errors=True)

    def test_index_keeps_one_entry_per_report(self):
        out = Path(tempfile.mkdtemp())
        try:
            weekly.update_index(out, {"html": "2026-12-04.html", "week_end": "2026-12-04", "built": "a"})
            weekly.update_index(out, {"html": "2026-12-11.html", "week_end": "2026-12-11", "built": "b"})
            idx = weekly.update_index(out, {"html": "2026-12-11.html", "week_end": "2026-12-11", "built": "c"})
            self.assertEqual([r["week_end"] for r in idx["reports"]], ["2026-12-11", "2026-12-04"])
            self.assertEqual(idx["reports"][0]["built"], "c")
        finally:
            shutil.rmtree(out, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
