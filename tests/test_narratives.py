"""Tests for the market stories turned into fixed rules (engine/narratives.py). Standard library only."""
from __future__ import annotations

import datetime as dt
import unittest

from engine import narratives as NV


def monthly(start: str, values: list[float]) -> list[list]:
    y, m = int(start[:4]), int(start[5:7])
    out = []
    for v in values:
        out.append([f"{y:04d}-{m:02d}-01", v])
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    return out


class CountingTests(unittest.TestCase):
    def test_runs_of_months(self):
        runs = NV.episodes(["2020-01", "2020-02", "2020-04", "2021-12", "2022-01"])
        self.assertEqual(runs, [["2020-01", "2020-02"], ["2020-04", "2020-04"], ["2021-12", "2022-01"]])
        self.assertEqual([NV.run_label(r) for r in runs], ["Jan–Feb 2020", "Apr 2020", "Dec 2021 – Jan 2022"])
        self.assertEqual(NV.episodes([]), [])

    def test_monthly_helpers(self):
        self.assertEqual(NV.month_avg([["2026-11-07", 200], ["2026-11-14", 220], ["2026-12-05", 190], ["2026-12-12", None]]),
                         {"2026-11": 210.0, "2026-12": 190.0})
        s = {"2026-10": 1.0, "2026-11": 2.0}
        self.assertEqual(NV.latest(s), "2026-11")
        self.assertEqual(NV.latest(s, before="2026-11"), "2026-10")
        self.assertIsNone(NV.latest({}))
        self.assertAlmostEqual(NV.Data.yoy({"2026-11": 110.0, "2025-11": 100.0}, "2026-11"), 10.0)
        self.assertIsNone(NV.Data.yoy({"2026-11": 110.0}, "2026-11"))
        self.assertEqual(NV.Data.chg({"2026-11": 4.0, "2026-05": 3.5}, "2026-11", 6), 0.5)


class RuleTests(unittest.TestCase):
    def test_stocks_to_gdp_is_read_when_published(self):
        vals = {"2025-04-01": 220, "2025-07-01": 200, "2025-10-01": 215, "2026-01-01": 230}
        gdp = 20000.0
        X = NV.Data({}, [], {"GDP": [[d, gdp] for d in vals], "NCBEILQ027S": [[d, v * gdp * 10] for d, v in vals.items()]})
        self.assertIsNone(X.eqgdp_known("2025-08"))             # Q2 is not out until about ten weeks after June
        q, v, top = X.eqgdp_known("2025-09")
        self.assertEqual(q, "2025-04")
        self.assertAlmostEqual(v, 220)
        self.assertFalse(NV._eqgdp(X, "2025-12", {}))           # 200 is more than 5% below the 220 high
        self.assertTrue(NV._eqgdp(X, "2026-03", {}))            # 215 is within 5% of it
        self.assertEqual(X.eqgdp_known("2026-06")[0], "2026-01")
        self.assertIsNone(NV._eqgdp(X, "2025-01", {}))

    def test_market_rules(self):
        X = NV.Data({}, [], {}, [["2026-10-30", 100.0], ["2026-11-30", 85.0]])
        self.assertTrue(NV._near(X, "2026-11", {"dd": -5}))
        self.assertFalse(NV._near(X, "2026-11", {"dd": -12}))
        self.assertIsNone(NV._near(X, "2026-11", {}))
        self.assertTrue(NV._mom(X, "2026-11", {"mom12": 12}))
        self.assertTrue(NV._tech(X, "2026-11", {"dd": -5}))       # Nasdaq 15% below its record, S&P 500 holding
        self.assertFalse(NV._tech(X, "2026-11", {"dd": -12}))
        self.assertIsNone(NV._tech(X, "2026-09", {"dd": -5}))
        self.assertAlmostEqual(X.ixic_now[1], -15.0)

    def test_jobs_rules_read_the_month_before(self):
        fred = {"PAYEMS": monthly("2026-08-01", [159000, 159050, 159040, 159034]),
                "UNRATE": monthly("2025-01-01", [4.0] * 9 + [None] + [4.0] * 8 + [4.3, 4.5, 4.7, 4.8, 4.9])}
        fred["UNRATE"] = [r for r in fred["UNRATE"] if r[1] is not None]    # October 2025 was never published
        X = NV.Data(fred, [], {})
        self.assertTrue(NV._payrolls(X, "2026-12", {}))          # November's report: 6,000 fewer jobs
        self.assertFalse(NV._payrolls(X, "2026-10", {}))         # September's report: more jobs
        self.assertIsNone(NV._payrolls(X, "2026-08", {}))
        self.assertAlmostEqual(X.sahm("2026-11"), 0.8)
        self.assertTrue(NV._sahm(X, "2026-12", {}))
        self.assertIsNotNone(X.sahm("2025-12"))                  # a missing month is skipped, not fatal

    def test_both(self):
        yes, no, none = (lambda X, m, mk: True), (lambda X, m, mk: False), (lambda X, m, mk: None)
        self.assertTrue(NV._both(yes, yes)(None, "2026-11", {}))
        self.assertFalse(NV._both(yes, no)(None, "2026-11", {}))
        self.assertIsNone(NV._both(yes, none)(None, "2026-11", {}))
        self.assertIsNone(NV._both(none, no)(None, "2026-11", {}))

    def test_every_story_has_a_rule_written_out(self):
        keys = [n[0] for n in NV.NARRATIVES]
        self.assertEqual(len(keys), len(set(keys)))
        self.assertIn("eqgdp_record", keys)
        for key, title, rule, test in NV.NARRATIVES:
            self.assertTrue(title and rule.endswith(".") and callable(test), key)


if __name__ == "__main__":
    unittest.main()
