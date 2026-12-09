"""Tests for the Odds page counts (engine/odds.py). Standard library only."""
from __future__ import annotations

import datetime as dt
import math
import unittest

from engine import narratives as NV, odds


def business_days(start: dt.date, end: dt.date):
    d = start
    while d <= end:
        if d.weekday() < 5:
            yield d
        d += dt.timedelta(days=1)


def synthetic_history(end=dt.date(2026, 12, 7)):
    """Deterministic daily prices with an uptrend, slow cycles (so there are bear markets) and monthly macro series."""
    rows = []
    for i, d in enumerate(business_days(dt.date(1950, 1, 3), end)):
        rows.append([d.isoformat(), round(100 * math.exp(0.0003 * i + 0.25 * math.sin(i / 400) + 0.04 * math.sin(i / 23)), 4)])
    fred = {k: [] for k in odds_series()}
    for y in range(1919, 2027):
        for m in range(1, 13):
            if (y, m) > (2026, 11):
                break
            t = (y - 1919) * 12 + m
            day = f"{y:04d}-{m:02d}-01"
            fred["FEDFUNDS"].append([day, 3 + 2 * math.sin(t / 30)])
            fred["GS10"].append([day, 5 + math.sin(t / 50)])
            fred["TB3MS"].append([day, 4 + 1.5 * math.sin(t / 30)])
            fred["BAA"].append([day, 6 + 0.5 * math.sin(t / 40)])
            fred["AAA"].append([day, 5 + 0.3 * math.sin(t / 40)])
    return {"spx": rows, "fred": fred}


def odds_series():
    return ("FEDFUNDS", "GS10", "TB3MS", "BAA", "AAA")


class HelperTests(unittest.TestCase):
    def test_month_arithmetic(self):
        self.assertEqual(odds.madd("2026-12", 1), "2027-01")
        self.assertEqual(odds.madd("2026-01", -1), "2025-12")
        self.assertEqual(odds.madd("2026-06", -18), "2024-12")
        self.assertEqual(odds.mlabel("2027-04"), "Apr 2027")

    def test_quantile(self):
        self.assertEqual(odds.quantile([3, 1, 2], 0.5), 2)
        self.assertAlmostEqual(odds.quantile([0, 10], 0.25), 2.5)
        self.assertIsNone(odds.quantile([], 0.5))

    def test_wilson_range(self):
        lo, hi = odds.wilson(18, 30)
        self.assertAlmostEqual(lo, 0.451, places=3)
        self.assertAlmostEqual(hi, 0.733, places=3)
        self.assertEqual(odds.wilson(0, 0), (None, None))

    def test_lean(self):
        self.assertEqual(odds.lean(55), "up")
        self.assertEqual(odds.lean(45), "down")
        self.assertEqual(odds.lean(50), "even")
        self.assertEqual(odds.lean(None), "even")


class DailyTests(unittest.TestCase):
    def setUp(self):
        days = list(business_days(dt.date(2020, 1, 1), dt.date(2021, 6, 30)))
        prices = [100.0 + i for i in range(len(days))]
        # March 2020: a 30% drop below the record, then a recovery
        self.march = [i for i, d in enumerate(days) if d.month == 3 and d.year == 2020]
        top = prices[self.march[0] - 1]
        for k, i in enumerate(self.march):
            prices[i] = top * (0.7 if k == 10 else 0.95)
        self.D = odds.Daily([[d.isoformat(), p] for d, p in zip(days, prices)])

    def test_records_month_ends_and_windows(self):
        D = self.D
        self.assertEqual(D.months[:3], ["2020-01", "2020-02", "2020-03"])
        self.assertEqual(D.d[D.me[0]], "2020-01-31")
        self.assertIsNone(D.avg200(10))
        self.assertIsNotNone(D.avg200(250))
        self.assertGreater(D.vol(D.me[3]), 0)
        self.assertAlmostEqual(min(D.under), 0.7, places=6)

    def test_outcome_counts_dips_rallies_records_and_bears(self):
        D = self.D
        o = D.outcome(1, 1)  # from the end of February through the end of March
        self.assertTrue(o["bear"])
        self.assertAlmostEqual(o["lo"], -30.0, places=6)
        self.assertFalse(o["high"])
        o = D.outcome(4, 6)  # steady climb later on
        self.assertGreater(o["ret"], 0)
        self.assertTrue(o["high"])
        self.assertFalse(o["bear"])

    def test_rest_of_month_moves(self):
        D = self.D
        full = D.month_move(D.mpos["2020-05"])
        rest = D.month_move(D.mpos["2020-05"], 15)
        self.assertGreater(full[0], rest[0])
        self.assertIsNone(D.month_move(D.mpos["2020-05"], 31))  # nothing left of the month


class ComputeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.today = dt.date(2026, 12, 7)
        fred_rows = {"DFEDTARU": [["2026-05-01", 3.75], ["2026-12-07", 4.0]], "T10Y3M": [["2026-12-04", 0.67]]}
        cls.out = odds.compute(synthetic_history(), None, fred_rows, cls.today, "2026-12-07T18:00:00Z")

    def test_shape(self):
        o = self.out
        self.assertIsNotNone(o)
        self.assertEqual(o["k"], odds.K)
        self.assertEqual([w["months"] for w in o["windows"]], [1, 3, 6, 12])
        self.assertEqual([r["key"] for r in o["now"]], [m[0] for m in odds.MEASURES])
        self.assertGreaterEqual(o["pool"]["from"], odds.POOL_START)
        self.assertLessEqual(o["pool"]["to"], "2025-11")
        self.assertEqual(len(o["fan"]["cats"]), 13)

    def test_today_uses_daily_fed_target_and_spread(self):
        now = {r["key"]: r for r in self.out["now"]}
        self.assertAlmostEqual(now["fed6"]["value"], 0.25)
        self.assertAlmostEqual(now["curve"]["value"], 0.67)
        self.assertEqual(now["curve"]["asof"], "2026-12-04")

    def test_matches_are_spread_out_and_counted(self):
        o = self.out
        idx = sorted(int(m["month"][:4]) * 12 + int(m["month"][5:7]) for m in o["matches"])
        self.assertTrue(all(b - a >= odds.SEP for a, b in zip(idx, idx[1:])))
        for w in o["windows"]:
            self.assertEqual(w["match"]["n"], odds.K)
            self.assertGreater(w["all"]["n"], 500)
            self.assertLessEqual(w["match"]["p_up_lo"], w["match"]["p_up"])
            self.assertGreaterEqual(w["match"]["p_up_hi"], w["match"]["p_up"])

    def test_fan_is_ordered(self):
        f = self.out["fan"]
        self.assertEqual(f["p50"][0], 0.0)
        for j in range(13):
            self.assertLessEqual(f["p10"][j], f["p25"][j])
            self.assertLessEqual(f["p25"][j], f["p50"][j])
            self.assertLessEqual(f["p50"][j], f["p75"][j])
            self.assertLessEqual(f["p75"][j], f["p90"][j])

    def test_radar_is_an_even_blend_and_starts_with_the_rest_of_this_month(self):
        r = self.out["radar"]
        self.assertEqual([c["month"] for c in r[:2]], ["2026-12", "2027-01"])
        self.assertEqual(r[0]["rest_from"], "2026-12-07")
        self.assertNotIn("rest_from", r[1])
        for c in r:
            self.assertAlmostEqual(c["p_up"], round((c["hist"]["p_up"] + c["match"]["p_up"]) / 2, 1))
            self.assertEqual(c["lean"], odds.lean(c["p_up"]))
            self.assertEqual(c["match"]["n"], odds.K)

    def test_both_sides_count_the_same_matches(self):
        o = self.out
        s = o["sides"]
        r12 = [m["r12"] for m in o["matches"]]
        self.assertEqual(s["bear"]["n"], sum(1 for r in r12 if r is not None and r < 0))
        self.assertEqual(s["bull"]["n"], sum(1 for r in r12 if r is not None and r > 0))
        self.assertEqual((s["bear"]["of"], s["bull"]["of"]), (odds.K, odds.K))
        self.assertEqual(s["bear"]["extreme"]["r12"], min(r12))
        self.assertEqual(s["bull"]["extreme"]["r12"], max(r12))
        self.assertEqual(len(s["bear"]["months"]), s["bear"]["n"])

    def test_three_year_baseline(self):
        a = self.out["all36"]
        self.assertGreater(a["n"], 500)
        self.assertAlmostEqual(a["p_up"] + a["p_down"], 100, delta=0.2)
        self.assertEqual(self.out["lean_pts"], NV.LEAN_PTS)

    def test_stories_are_counted_against_all_months(self):
        stories = {x["key"]: x for x in self.out["narratives"]}
        self.assertEqual(set(stories), {n[0] for n in NV.NARRATIVES})
        near = stories["near_record"]
        self.assertGreater(near["months"], 24)
        self.assertEqual(set(near["h"]), {"1", "3", "6", "12", "36"})
        self.assertEqual(near["h"]["36"]["edge"], round(near["h"]["36"]["p_up"] - self.out["all36"]["p_up"], 1))
        twelve = {w["months"]: w["all"] for w in self.out["windows"]}[12]
        self.assertEqual(near["h"]["12"]["edge"], round(near["h"]["12"]["p_up"] - twelve["p_up"], 1))
        for x in stories.values():
            if not x["months"]:
                continue
            self.assertIn(x["lean"], ("few", "none", "for", "against"))
            self.assertEqual(set(x["leans"]), set(x["h"]))
            if x["few"]:
                self.assertEqual(x["lean"], "few")
        # a story with no data is listed, not counted
        self.assertEqual((stories["payrolls_fell"]["months"], stories["payrolls_fell"]["since"]), (0, None))
        for side, want in (("bear", "against"), ("bull", "for")):
            for item in self.out["sides"][side]["narratives"]:
                st = stories[item["key"]]
                self.assertTrue(st["now"]["on"])
                self.assertTrue(item["h"])
                self.assertTrue(all(st["leans"][str(h)] == want for h in item["h"]))

    def test_not_enough_history(self):
        h = synthetic_history()
        h["spx"] = h["spx"][-3000:]
        self.assertIsNone(odds.compute(h, None, {}, self.today, "x"))
        self.assertIsNone(odds.compute(None, None, {}, self.today, "x"))


if __name__ == "__main__":
    unittest.main()
