"""Tests for the Treasury yield candles (engine/yields.py). Standard library only; no network."""
from __future__ import annotations

import datetime as dt
import unittest

from engine import yields as Y

D = dt.date


def weekdays(start: D, end: D):
    d = start
    while d <= end:
        if d.weekday() < 5:
            yield d
        d += dt.timedelta(days=1)


def utc_ts(y, mo, d, h, mi) -> int:
    return int(dt.datetime(y, mo, d, h, mi, tzinfo=dt.timezone.utc).timestamp())


class CandleTests(unittest.TestCase):
    def test_clean_fills_missing_values_and_trims_bad_wicks(self):
        rows = Y.clean([[0, None, None, None, 4.0], [1, 4.0, 4.9, 3.0, 4.2], [2, 4.2, 4.1, 4.3, 4.25], [3, 4.2, 4.3, 4.1, 4.25]], cap=0.5)
        self.assertEqual(rows[0], [0, 4.0, 4.0, 4.0, 4.0])
        self.assertEqual(rows[1], [1, 4.0, 4.2, 4.0, 4.2])      # wicks longer than the cap
        self.assertEqual(rows[2], [2, 4.2, 4.25, 4.2, 4.25])    # a high below the body, a low above it
        self.assertEqual(rows[3], [3, 4.2, 4.3, 4.1, 4.25])     # a normal candle is left alone

    def test_to_days_merges_bars_of_one_local_day(self):
        res = {"gmtoffset": -18000, "bars": [
            [utc_ts(2026, 12, 8, 14, 30), 4.10, 4.15, 4.05, 4.12],
            [utc_ts(2026, 12, 8, 20, 0), 4.12, 4.20, 4.11, 4.18],
            [utc_ts(2026, 12, 9, 3, 0), 4.18, 4.19, 4.00, 4.02],    # 10 p.m. ET on Dec 8
            [utc_ts(2026, 12, 9, 15, 0), 4.02, 4.06, 4.01, 4.05],
        ]}
        self.assertEqual(Y.to_days(res), [["2026-12-08", 4.10, 4.20, 4.00, 4.02], ["2026-12-09", 4.02, 4.06, 4.01, 4.05]])

    def test_close_only_days_open_at_the_previous_close(self):
        rows = [["2026-01-02", 4.0, 4.0, 4.0, 4.0], ["2026-01-05", 4.1, 4.1, 4.1, 4.1],
                ["2026-01-06", 4.05, 4.2, 4.0, 4.1], ["2026-09-01", 4.5, 4.5, 4.5, 4.5]]
        out = Y.close_only_to_candles(rows)
        self.assertEqual(out[0], ["2026-01-02", 4.0, 4.0, 4.0, 4.0])
        self.assertEqual(out[1], ["2026-01-05", 4.0, 4.1, 4.0, 4.1])
        self.assertEqual(out[2], rows[2])                       # real highs and lows are kept
        self.assertEqual(out[3], rows[3])                       # nothing opens across a long gap

    def test_gaps_and_first_real_highs_and_lows(self):
        self.assertEqual(Y.day_gaps([["2026-01-02"], ["2026-01-05"], ["2026-03-10"], ["2026-03-11"]]), [["2026-01-05", "2026-03-10"]])
        days = [d.isoformat() for d in weekdays(D(2026, 1, 1), D(2026, 3, 31))]
        flat = lambda d: [d, 4.0, 4.0, 4.0, 4.0]          # noqa: E731
        real = lambda d: [d, 4.0, 4.1, 3.9, 4.05]         # noqa: E731
        rows = [flat(d) for d in days[:5]] + [real(d) for d in days[5:8]] + [flat(d) for d in days[8:10]] + [real(d) for d in days[10:]]
        self.assertEqual(Y.first_real_ohlc(rows), days[10])   # a short run of real candles is not enough
        self.assertIsNone(Y.first_real_ohlc([flat(d) for d in days]))

    def test_weekly_and_monthly_candles(self):
        rows = [["2026-11-30", 4.0, 4.1, 3.9, 4.05], ["2026-12-01", 4.05, 4.3, 4.0, 4.2], ["2026-12-04", 4.2, 4.25, 3.8, 3.9],
                ["2026-12-07", 3.9, 4.0, 3.85, 3.95], ["2026-12-08", 3.95, 4.4, 3.9, 4.35]]
        self.assertEqual(Y.aggregate(rows, Y.week_key), [["2026-11-30", 4.0, 4.3, 3.8, 3.9], ["2026-12-07", 3.9, 4.4, 3.85, 4.35]])
        self.assertEqual(Y.aggregate(rows, Y.month_key), [["2026-11-30", 4.0, 4.1, 3.9, 4.05], ["2026-12-01", 4.05, 4.4, 3.8, 4.35]])

    def test_encoding_round_trips(self):
        rows = [["1962-01-02", 4.06, 4.06, 4.06, 4.06], ["1962-01-03", 4.06, 4.07, 4.03, 4.03], ["1962-02-01", 4.03, 4.1, 3.99, 4.088]]
        enc = Y.encode_days(rows)
        self.assertEqual(enc["d0"], "1962-01-02")
        self.assertEqual(enc["dt"], [0, 1, 29])
        self.assertEqual(enc["c"], [4060, -30, 58])
        back = Y.decode_days(enc)
        for a, b in zip(rows, back):
            self.assertEqual(a[0], b[0])
            for x, y in zip(a[1:], b[1:]):
                self.assertAlmostEqual(x, y, places=9)
        self.assertIsNone(Y.encode_days([]))
        bars = [[utc_ts(2026, 12, 9, 13, 20), 4.95, 4.96, 4.94, 4.95], [utc_ts(2026, 12, 9, 13, 25), 4.95, 4.97, 4.95, 4.96]]
        ie = Y.encode_intraday(bars)
        self.assertEqual(ie["m0"], bars[0][0] // 60)
        self.assertEqual(ie["dm"], [0, 5])
        self.assertEqual(ie["h"], [10, 10])


class QuoteTests(unittest.TestCase):
    def setUp(self):
        days = list(weekdays(D(2025, 1, 2), D(2026, 12, 8)))
        # a steady climb of one basis point a day, so the latest close is the highest on record
        self.rows = [[d.isoformat(), 4.0 + i / 100, 4.0 + i / 100 + 0.02, 4.0 + i / 100 - 0.02, 4.0 + i / 100] for i, d in enumerate(days)]

    def test_daily_quote(self):
        q = Y.quote(self.rows, [], None)
        last = self.rows[-1][4]
        self.assertEqual(q["session"], "2026-12-08")
        self.assertAlmostEqual(q["last"], round(last, 3))
        self.assertAlmostEqual(q["chg_bp"], 1.0)
        self.assertAlmostEqual(q["w1_bp"], 5.0)                 # five trading days in a week
        ytd = next(r for r in reversed(self.rows) if r[0] <= "2025-12-31")
        self.assertAlmostEqual(q["ytd_bp"], round((last - ytd[4]) * 100, 1))
        self.assertEqual(q["hi52"], [self.rows[-1][0], self.rows[-1][4]])
        self.assertEqual(q["high_since"], "start")              # never higher before
        self.assertIsNone(q["low_since"])
        self.assertIsNone(q["time"])

    def test_intraday_quote_uses_the_latest_bar(self):
        t0 = utc_ts(2026, 12, 9, 13, 20)
        i5 = [[t0, 6.0, 6.05, 5.99, 6.02], [t0 + 300, 6.02, 6.1, 6.0, 6.08]]
        q = Y.quote(self.rows, i5, t0 + 600)
        self.assertEqual(q["session"], "2026-12-09")
        self.assertAlmostEqual(q["last"], 6.08)
        self.assertAlmostEqual(q["chg_bp"], round((6.08 - self.rows[-1][4]) * 100, 1))
        self.assertEqual((q["open"], q["high"], q["low"]), (6.0, 6.1, 5.99))
        self.assertEqual(q["time"], "2026-12-09T13:30:00Z")     # the end of the last five-minute bar


class TierTests(unittest.TestCase):
    def test_tiers_join_older_records_and_fill_gaps(self):
        days = [[d.isoformat(), 5.0, 5.0, 5.0, 5.0] for d in weekdays(D(1990, 1, 2), D(2026, 12, 8))
                if not (D(2000, 3, 1) <= d <= D(2000, 5, 31))]
        deep = [[f"{y}-{m:02d}-01", 8.0, 8.0, 8.0, 8.0] for y in range(1980, 1996) for m in range(1, 13)]
        fill = [[f"2000-{m:02d}-01", 6.0, 6.0, 6.0, 6.0] for m in range(1, 13)]
        t = Y.tiers(days, deep, fill)
        m = Y.decode_days(t["m"])
        self.assertEqual(m[0][0], "1980-01-01")
        jan90 = next(r for r in m if r[0].startswith("1990-01"))
        self.assertEqual(jan90[1:], [8.0, 8.0, 5.0, 5.0])      # opens at the older record's last value
        self.assertEqual(len([r for r in m if r[0] < "1990-01"]), 120)   # older rows only before the daily data
        patch = [r for r in m if "2000-03" <= r[0][:7] <= "2000-05"]
        self.assertEqual([r[0] for r in patch], ["2000-03-01", "2000-04-01", "2000-05-01"])
        self.assertEqual(patch[0][1], 5.0)                      # the stand-in opens at the last daily close
        jun = next(r for r in m if r[0].startswith("2000-06"))
        self.assertEqual(jun[1], 6.0)                           # and the daily data reopen at the stand-in's close
        d = Y.decode_days(t["d"])
        self.assertGreaterEqual(d[0][0], "2023-12-07")
        self.assertEqual(d[-1][0], "2026-12-08")
        w = Y.decode_days(t["w"])
        self.assertEqual(w[0][0], "1990-01-02")

    def test_deep_history_eras(self):
        fetched = {
            "Long Interest Rate": [[f"{y}-{m:02d}-01", 4.0] for y in range(1871, 1961) for m in range(1, 13)],
            "GS10": [[f"{y}-{m:02d}-01", 3.0] for y in range(1953, 1963) for m in range(1, 13) if (y, m) >= (1953, 4)],
        }
        rows, eras = Y.deep_history("10Y", "1962-01-02", fetched)
        self.assertEqual([e[:2] for e in eras], [["1871-01-01", "1953-04-01"], ["1953-04-01", "1962-01-02"]])
        self.assertEqual(eras[0][3], Y.SHORT["Long Interest Rate"])
        self.assertEqual(eras[1][3], Y.SHORT["GS10"])
        self.assertEqual(rows[0][0], "1871-01-01")
        apr53 = next(r for r in rows if r[0] == "1953-04-01")
        self.assertEqual(apr53[1:], [4.0, 4.0, 3.0, 3.0])       # where the records meet, the candle shows the step
        self.assertEqual(Y.deep_history("2Y", "1976-06-01", fetched), ([], []))


if __name__ == "__main__":
    unittest.main()
