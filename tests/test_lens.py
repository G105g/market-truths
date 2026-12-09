"""Tests for the long lens (engine/lens.py): closest past months and stocks against the size of the economy.
Standard library only; synthetic data."""
from __future__ import annotations

import datetime as dt
import math
import statistics
import unittest

from engine import lens
from engine.odds import madd

D = dt.date


def weekdays(start: D, end: D):
    d = start
    while d <= end:
        if d.weekday() < 5:
            yield d
        d += dt.timedelta(days=1)


def months(y0: int, last=(2026, 11)):
    y, m = y0, 1
    while (y, m) <= last:
        yield f"{y:04d}-{m:02d}-01"
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)


def quarters(n: int, start: int = 1951) -> list[str]:
    return [f"{start + q // 4}-{(q % 4) * 3 + 1:02d}-01" for q in range(n)]


def mdist(a: str, b: str) -> int:
    return abs((int(a[:4]) - int(b[:4])) * 12 + int(a[5:7]) - int(b[5:7]))


class LensComputeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        shiller, cpi = [], []
        for i, d in enumerate(months(1871)):
            p = 5 * math.exp(0.0045 * i + 0.25 * math.sin(i / 45))
            c = 10 * math.exp(0.002 * i + 0.01 * math.sin(i / 20))
            shiller.append([d, 4 + 2 * math.sin(i / 90), 16 + 9 * math.sin(i / 70), p / 15, p, c])
            if d >= "1913-01-01":
                cpi.append([d, c])
        last_p = shiller[-1][4]
        spx = [[d.isoformat(), last_p * (1 + 0.001 * k)] for k, d in enumerate(weekdays(D(2026, 11, 2), D(2026, 12, 8)))]
        history = {"shiller": shiller, "fred": {"CPIAUCNS": cpi}, "spx": spx}
        fred_rows = {"DGS10": [["2026-12-08", 4.98]], "T10Y3M": [["2026-12-08", 0.6]]}
        cls.out = lens.compute(history, None, fred_rows, D(2026, 12, 9), "2026-12-09T18:00:00Z")

    def test_matches_are_old_enough_and_apart(self):
        o = self.out
        self.assertIsNotNone(o)
        self.assertEqual(o["k"], lens.K)
        self.assertEqual(o["first_month"], "1871-01")
        self.assertEqual(o["pool"]["from"], "1872-01")             # the first month with a 12-month change
        self.assertLessEqual(o["pool"]["to"], madd("2026-12", -lens.RECENT))
        ms = [m["month"] for m in o["matches"]]
        self.assertTrue(all(m <= "2024-12" for m in ms))
        self.assertTrue(all(mdist(a, b) >= lens.SEP for i, a in enumerate(ms) for b in ms[i + 1:]))
        ds = [m["distance"] for m in o["matches"]]
        self.assertEqual(ds, sorted(ds))

    def test_paths_are_indexed_to_the_month(self):
        o = self.out
        self.assertEqual(len(o["today_path"]), lens.WIN + 1)
        self.assertEqual(o["today_path"][-1], 100.0)
        for m in o["matches"]:
            self.assertEqual(len(m["path"]), 2 * lens.WIN + 1)
            self.assertEqual(m["path"][lens.WIN], 100.0)
            self.assertEqual(set(m["values"]), {k for k, *_ in lens.MEASURES + lens.EXTRAS})
        self.assertEqual([p["title"] for p in o["peaks"]], [t for _, t in lens.PEAKS])

    def test_today(self):
        o = self.out
        self.assertEqual(o["month"], "2026-12")
        self.assertEqual(o["now"]["rate"], 4.98)
        self.assertEqual(o["asof"]["rate"], "2026-12-08")
        self.assertEqual(o["now"]["curve"], 0.6)
        self.assertTrue(all(0 <= v <= 100 for v in o["pct"].values()))
        self.assertIsNone(o["eqgdp"])                              # no GDP data given

    def test_not_enough_history(self):
        self.assertIsNone(lens.compute(None, None, {}, D(2026, 12, 9), "x"))
        self.assertIsNone(lens.compute({"shiller": []}, None, {}, D(2026, 12, 9), "x"))


class EqGdpPeakTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        qs = quarters(302)                       # 1951 Q1 to 2026 Q2
        # ten-year waves peaking at 100% of GDP, then a climb to a record 120% at the end
        ratio = [60 + 40 * math.sin(2 * math.pi * q / 40) for q in range(294)] + [60 + 7.5 * (q - 293) for q in range(294, 302)]
        level = dict(zip(qs, ratio))
        gdp = 20000.0
        cls.fred_rows = {"GDP": [[d, gdp] for d in qs], "NCBEILQ027S": [[d, r * gdp * 10] for d, r in zip(qs, ratio)]}
        # the S&P 500 holds one level per quarter, ten times the ratio, so its drops are known in advance
        cls.spx = [[d.isoformat(), 10 * level.get(f"{d.year}-{(d.month - 1) // 3 * 3 + 1:02d}-01", ratio[-1])]
                   for d in weekdays(D(1951, 1, 1), D(2026, 12, 8))]
        cls.out = lens.eqgdp_peaks(cls.fred_rows, cls.spx)

    def test_peaks_found_with_hindsight(self):
        o = self.out
        self.assertEqual([p["label"] for p in o["peaks"]],
                         ["Q3 1953", "Q3 1963", "Q3 1973", "Q3 1983", "Q3 1993", "Q3 2003", "Q3 2013", "Q3 2023"])
        self.assertTrue(all(p["ratio"] == 100 for p in o["peaks"]))
        self.assertTrue(all(p["ratio_drop"] <= -20 for p in o["peaks"]))

    def test_drawdowns_after_each_peak(self):
        first = self.out["peaks"][0]
        # three years after September 1953 the lowest level is the quarter twelve steps on, Q3 1956
        self.assertEqual(first["spx_from"], "1953-09-30")
        self.assertEqual(first["spx_low_day"], "1956-07-02")
        self.assertEqual(first["months_to_low"], 34)
        expect = round((60 + 40 * math.sin(2 * math.pi * 22 / 40)) / 100 * 100 - 100, 1)
        self.assertAlmostEqual(first["spx_drop"], expect, places=1)
        last = self.out["peaks"][-1]
        self.assertAlmostEqual(last["spx_drop"], -32.5, places=1)  # cut short by the climb to the record
        drops = [p["spx_drop"] for p in self.out["peaks"]]
        self.assertEqual(self.out["median_drop"], round(statistics.median(drops), 1))
        self.assertEqual(len(drops) % 2, 0)  # an even count: the median is the average of the two middle drops

    def test_today_is_a_record(self):
        o = self.out
        self.assertEqual((o["now"], o["now_label"], o["record"], o["is_record"]), (120, "Q2 2026", 120, True))

    def test_needs_enough_data(self):
        self.assertIsNone(lens.eqgdp_peaks({}, self.spx))
        self.assertIsNone(lens.eqgdp_peaks(self.fred_rows, []))
        short = {k: v[:30] for k, v in self.fred_rows.items()}
        self.assertIsNone(lens.eqgdp_peaks(short, self.spx))


if __name__ == "__main__":
    unittest.main()
