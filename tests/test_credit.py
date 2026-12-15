import datetime as dt
import unittest

from engine import credit, events, sources


class CreditHistoryTests(unittest.TestCase):

    def test_what_followed_months_like_the_latest(self):
        # 1.0 for 24 months, then 2.0 for 12, then back to 1.0: the latest month (1.0) has many like it
        vals = [1.0] * 24 + [2.0] * 12 + [1.0] * 6
        S = {credit.madd("2000-01", i): v for i, v in enumerate(vals)}
        o = credit.follow(S, band=0.1, horizons=(3, 12))
        self.assertEqual(o["now"], 1.0)
        self.assertEqual(o["first"], "2000-01")
        self.assertEqual(o["high"], ["2002-01", 2.0])
        three, twelve = o["after"]
        # months 0-23 and 36-38 have three months after them: 27 months, two separate stretches
        self.assertEqual((three["n"], three["episodes"]), (27, 2))
        self.assertEqual(three["wider"], 3)          # months 21-23 run into the 2.0 stretch
        self.assertEqual(three["narrower"], 0)
        self.assertEqual(three["widest"], ["2001-10", 1.0])
        self.assertEqual(twelve["n"], 24)              # months 0-23 only; later ones have no 12 months after
        self.assertEqual(twelve["wider"], 12)

    def test_month_arithmetic_and_spread(self):
        self.assertEqual(credit.madd("1999-11", 3), "2000-02")
        self.assertEqual(credit.madd("2000-02", -3), "1999-11")
        self.assertEqual(credit.episodes(["2000-01", "2000-02", "2000-04"]), 2)
        fred = {"BAA": [["2000-01-01", 8.0], ["2000-02-01", 8.5]], "GS10": [["2000-02-01", 6.0]]}
        self.assertEqual(credit.spread(fred, "BAA", "GS10"), {"2000-02": 2.5})
        self.assertEqual(credit.outlook(fred), {})     # too short to count anything


class FdicTests(unittest.TestCase):

    def test_failures_from_the_bankfind_api(self):
        rows = [{"data": {"NAME": "NANO BANC", "CITY": "IRVINE", "CITYST": "IRVINE, CA", "PSTALP": "CA", "CERT": 58590,
                          "FAILDATE": "9/25/2026", "BIDNAME": "SUNWEST BANK"}},
                {"data": {"NAME": "UNITED FIDELITY BANK FSB", "CITYST": "EVANSVILLE, IN", "CERT": 29566,
                          "FAILDATE": "11/27/2026", "BIDNAME": "FIRST-CITIZENS BANK&TRUST CO"}},
                {"data": {"NAME": "BAD DATE BANK", "FAILDATE": "pending"}}]
        out = sources.parse_fdic_api(rows)
        self.assertEqual([f["bank"] for f in out], ["United Fidelity Bank FSB", "Nano Banc"])   # newest first
        self.assertEqual(out[0], {"bank": "United Fidelity Bank FSB", "city": "Evansville", "state": "IN", "cert": "29566",
                                  "acquirer": "First-Citizens Bank & Trust Co", "closed": "2026-11-27"})
        self.assertEqual(out[1]["acquirer"], "Sunwest Bank")


class FedDatesTests(unittest.TestCase):

    def test_fed_dates_link_to_the_fed_calendar_and_decisions_are_marked(self):
        fomc = [{"start": "2027-01-26", "end": "2027-01-27", "sep": False}]
        fedcal = [{"month": "2026-12", "days": "16", "time": "9:00 a.m.", "type": "Speeches",
                   "title": "Speech - Vice Chair for Supervision Michelle W. Bowman", "description": "", "location": "",
                   "link": "https://www.federalreserve.gov/newsevents/speech/x.htm"}]
        cal = events.build_calendar(fomc, [], dt.date(2026, 12, 15), fedcal=fedcal)
        fed = [e for e in cal if e["kind"] == "fed"]
        self.assertTrue(fed)
        self.assertTrue(all(e["url"] == events.FED_CAL_URL for e in fed))
        decisions = [e for e in fed if e.get("decision")]
        self.assertEqual([e["date"] for e in decisions], ["2027-01-27"])   # the Dec 16 speech is not a decision
        self.assertTrue(any(e["date"] == "2026-12-16" and not e.get("decision") for e in fed))


if __name__ == "__main__":
    unittest.main()
