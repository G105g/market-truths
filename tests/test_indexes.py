import datetime as dt
import unittest

from engine import indexes as I
from engine import yields as Y


class IndexTests(unittest.TestCase):

    def test_dow_history_ships_with_the_program(self):
        rows = I.read_dow()
        self.assertEqual(rows[0], ["1896-05-26", 31.58])         # MeasuringWorth's scaled first close
        self.assertEqual(rows[-1], ["1991-12-31", 3168.83])
        self.assertGreater(len(rows), 26000)
        by_day = dict(rows)
        self.assertEqual(by_day["1929-09-03"], 381.17)           # published closes from 1914 on
        self.assertEqual(by_day["1932-07-08"], 41.22)
        self.assertEqual(by_day["1987-10-19"], 1738.74)

    def test_falls_from_a_record(self):
        pts = [["2000-01-03", 100], ["2000-06-01", 120], ["2001-01-02", 90], ["2001-06-01", 95], ["2002-01-02", 121],
               ["2003-01-02", 130], ["2003-06-02", 110], ["2004-01-02", 100]]
        f = I.falls(pts)
        self.assertEqual(len(f), 2)
        self.assertEqual((f[0]["peak"], f[0]["low"], f[0]["fall"], f[0]["back"]), ("2000-06-01", "2001-01-02", -25.0, "2002-01-02"))
        self.assertEqual(f[0]["months_down"], 7)
        self.assertEqual(f[0]["months_back"], 19)
        self.assertEqual((f[1]["peak"], f[1]["fall"], f[1]["back"]), ("2003-01-02", -23.1, None))  # not back yet
        self.assertEqual(I.falls([["2000-01-03", 100], ["2000-02-01", 85], ["2000-03-01", 101]]), [])  # under 20%

    def test_year_by_year(self):
        y = I.years([["2024-12-31", 100.0], ["2025-06-30", 90.0], ["2025-12-31", 110.0], ["2026-03-31", 99.0]])
        self.assertEqual(y, [[2024, 100.0, None], [2025, 110.0, 10.0], [2026, 99.0, -10.0]])

    def test_wicks_capped_as_a_share_of_price(self):
        bars = I.clean([[0, 100.0, 180.0, 99.0, 101.0], [1, 100.0, 101.5, 99.5, 101.0]], 0.25)
        self.assertEqual(bars[0][2], 101.0)    # an 80% spike is a bad tick: the high falls back to the body
        self.assertEqual(bars[1][2], 101.5)    # a normal wick stays

    def test_points_encode_in_hundredths(self):
        rows = [["1896-05-26", 31.58, 31.58, 31.58, 31.58], ["1896-05-27", 31.58, 31.6, 31.3, 31.39],
                ["2026-12-15", 48000.12, 48210.5, 47800.0, 47889.33]]
        enc = Y.encode_days(rows, 100)
        self.assertEqual(enc["s"], 100)
        back = Y.decode_days(enc)
        for a, b in zip(rows, back):
            self.assertEqual(a[0], b[0])
            for x, z in zip(a[1:], b[1:]):
                self.assertAlmostEqual(x, z, places=2)
        self.assertNotIn("s", Y.encode_days(rows[:1]))       # yields keep their thousandths, unmarked

    def test_quote_facts(self):
        days = [[(dt.date(2025, 1, 1) + dt.timedelta(days=i)).isoformat(), 0, 0, 0, 100.0 + i] for i in range(400)]
        days = [[d, c, c, c, c] for d, _, _, _, c in days]
        q = I.quote(days, [], None)
        self.assertEqual(q["last"], 499.0)
        self.assertEqual(q["chg"], 1.0)
        self.assertEqual(q["record"], [days[-1][0], 499.0])
        self.assertEqual(q["off_record"], 0.0)


if __name__ == "__main__":
    unittest.main()
