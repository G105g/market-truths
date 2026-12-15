"""Tests for the refresh pace, the polite pause after HTTP 429, files written only when they change,
today's yield candle and the Windows program's refresh settings. Standard library only."""
from __future__ import annotations

import datetime as dt
import json
import re
import shutil
import tempfile
import threading
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

from engine import __version__, build, pace, util, yields
from engine.util import FetchError

UTC = dt.timezone.utc
ROOT = Path(__file__).resolve().parents[1]


def at(s: str) -> dt.datetime:
    return dt.datetime.fromisoformat(s).replace(tzinfo=UTC)


def cron_field(spec: str, value: int) -> bool:
    """Match one cron field with the forms the workflow uses: *, */n, a-b, a-b/n, lists and numbers."""
    for part in spec.split(","):
        rng, _, step = part.partition("/")
        step = int(step) if step else 1
        if rng == "*":
            lo, hi = 0, 10 ** 6
        elif "-" in rng:
            lo, hi = (int(x) for x in rng.split("-"))
        else:
            lo = hi = int(rng)
        if lo <= value <= hi and (value - lo) % step == 0:
            return True
    return False


def cron_match(line: str, t: dt.datetime) -> bool:
    minute, hour, dom, month, dow = line.split()
    return (cron_field(minute, t.minute) and cron_field(hour, t.hour) and cron_field(dom, t.day)
            and cron_field(month, t.month) and cron_field(dow, (t.weekday() + 1) % 7))  # cron: 0 = Sunday


class PhaseTests(unittest.TestCase):
    def test_open_day_and_quiet(self):
        # Wednesday Dec 9, 2026; Eastern standard time (UTC-5)
        self.assertEqual(pace.phase(at("2026-12-09T14:24")), pace.DAY)    # 9:24 a.m. ET
        self.assertEqual(pace.phase(at("2026-12-09T14:25")), pace.OPEN)   # 9:25
        self.assertEqual(pace.phase(at("2026-12-09T21:14")), pace.OPEN)   # 4:14 p.m.
        self.assertEqual(pace.phase(at("2026-12-09T21:15")), pace.DAY)    # 4:15 p.m.
        self.assertEqual(pace.phase(at("2026-12-10T00:59")), pace.DAY)    # 7:59 p.m.
        self.assertEqual(pace.phase(at("2026-12-10T01:00")), pace.QUIET)  # 8 p.m.
        self.assertEqual(pace.phase(at("2026-12-09T08:59")), pace.QUIET)  # 3:59 a.m.
        self.assertEqual(pace.phase(at("2026-12-09T09:00")), pace.DAY)    # 4 a.m.

    def test_summer_time_weekends_holidays_and_early_closes(self):
        self.assertEqual(pace.phase(at("2026-07-08T13:30")), pace.OPEN)   # 9:30 a.m. EDT
        self.assertEqual(pace.phase(at("2026-07-08T13:24")), pace.DAY)
        self.assertEqual(pace.phase(at("2026-12-12T16:00")), pace.QUIET)  # Saturday
        self.assertEqual(pace.phase(at("2026-12-25T16:00")), pace.QUIET)  # Christmas
        self.assertEqual(pace.phase(at("2026-11-27T18:14")), pace.OPEN)   # 1:14 p.m. the day after Thanksgiving (1 p.m. close)
        self.assertEqual(pace.phase(at("2026-11-27T18:15")), pace.DAY)

    def test_program_pace_and_next_refresh(self):
        self.assertEqual(pace.program_every(1, at("2026-12-09T15:00")), 1)
        self.assertEqual(pace.program_every(2, at("2026-12-09T15:00")), 2)
        self.assertEqual(pace.program_every(1, at("2026-12-09T13:00")), 5)    # 8 a.m.: around the session
        self.assertEqual(pace.program_every(30, at("2026-12-09T13:00")), 30)  # a slower choice stays slower
        self.assertEqual(pace.program_every(1, at("2026-12-12T15:00")), 15)   # Saturday
        self.assertEqual(pace.program_every("junk", at("2026-12-09T15:00")), pace.DEFAULT)
        self.assertEqual(pace.program_every(0, at("2026-12-09T15:00")), 1)
        # 7:58 p.m.: the pace is 5 minutes, but the next refresh comes at 8:13 when the 15-minute night pace starts
        self.assertEqual(pace.program_next(1, at("2026-12-10T00:58")), 15)
        self.assertEqual(pace.program_next(1, at("2026-12-09T14:20")), 5)     # 9:20 a.m.: next at 9:25, the open
        self.assertEqual(pace.program_next(1, at("2026-12-09T16:00")), 1)


class CloudScheduleTests(unittest.TestCase):
    def test_slots_match_the_workflow_cron_lines(self):
        text = (ROOT / ".github" / "workflows" / "refresh.yml").read_text(encoding="utf-8")
        lines = re.findall(r'cron:\s*"([^"]+)"', text)
        self.assertEqual(len(lines), 3)
        t, end = at("2026-12-07T00:00"), at("2026-12-14T00:00")  # Monday to Monday
        n = 0
        while t < end:
            want = any(cron_match(c, t) for c in lines)
            self.assertEqual(pace.cloud_slot(t), want, t.isoformat())
            n += want
            t += dt.timedelta(minutes=1)
        self.assertEqual(n, 5 * (10 * 12 + 14) + 2 * 8)  # 5-minute steps for 10 hours plus 14 hourly runs; 8 a day at weekends

    def test_gaps_between_runs(self):
        self.assertEqual(pace.cloud_every(at("2026-12-09T15:07")), 5)
        self.assertEqual(pace.cloud_every(at("2026-12-09T12:03")), 55)       # first 5-minute run after the hourly 11:07
        self.assertEqual(pace.cloud_every(at("2026-12-12T12:08")), 180)      # Saturday
        self.assertEqual(pace.cloud_next(at("2026-12-09T15:07")), 5)
        self.assertEqual(pace.cloud_next(at("2026-12-11T21:57")), 10)        # Friday: the last 5-minute run, then 22:07
        self.assertEqual(pace.cloud_next(at("2026-12-12T01:00")), 127)       # Saturday 3:07
        self.assertAlmostEqual(pace.cloud_next(at("2026-12-09T15:07:30")), 4.5)

    def test_live_copies_expire_before_the_next_run(self):
        for every in [*pace.CHOICES, 5, 10, 55, 60, 180]:
            self.assertLess(pace.live_ttl(every), max(every, 0.6))
            self.assertLessEqual(pace.live_ttl(every), 15)
            self.assertGreaterEqual(pace.news_ttl(every), 4)
            self.assertLessEqual(pace.news_ttl(every), 25)
            self.assertGreaterEqual(pace.slow_ttl(every), 5)
        self.assertLess(pace.news_ttl(5), 5)  # each 5-minute cloud run fetches news


class RestAfter429Tests(unittest.TestCase):
    def tearDown(self):
        util._REST.clear()

    def test_a_site_that_says_429_is_left_alone(self):
        calls = []

        def urlopen(req, timeout):
            calls.append(req.full_url)
            raise urllib.error.HTTPError(req.full_url, 429, "Too Many Requests", {"Retry-After": "120"}, None)
        with mock.patch("urllib.request.urlopen", urlopen), mock.patch("time.sleep"):
            with self.assertRaises(FetchError) as e:
                util.fetch("https://query1.example.com/a")
            self.assertIn("429", str(e.exception))
            self.assertEqual(len(calls), 1)  # no retries after a 429
            self.assertAlmostEqual(util.resting("query1.example.com"), 120, delta=2)
            with self.assertRaises(FetchError) as e2:
                util.fetch("https://query1.example.com/b")
            self.assertIn("resting", str(e2.exception))
            self.assertEqual(len(calls), 1)  # not even asked
            with self.assertRaises(FetchError):
                util.fetch("https://other.example.com/c")
            self.assertEqual(len(calls), 2)  # other sites are not affected

    def test_a_site_that_stops_answering_is_skipped_for_a_while(self):
        util._SILENT.clear()
        self.addCleanup(util._SILENT.clear)
        calls = []
        answer = {"ok": False}

        class Resp:
            headers = {}
            def __enter__(self): return self
            def __exit__(self, *a): return False
            def read(self): return b"x,y"

        def urlopen(req, timeout):
            calls.append(req.full_url)
            if not answer["ok"]:
                raise TimeoutError("timed out")
            return Resp()
        with mock.patch("urllib.request.urlopen", urlopen), mock.patch("time.sleep"):
            with self.assertRaises(FetchError):
                util.fetch("https://slow.example.com/a")              # three tries, three timeouts
            self.assertEqual(len(calls), util.SILENT_AFTER)
            with self.assertRaises(FetchError) as e:
                util.fetch("https://slow.example.com/b")
            self.assertIn("not answering", str(e.exception))
            self.assertIn("timed out", str(e.exception))
            self.assertEqual(len(calls), util.SILENT_AFTER)            # not asked again
            answer["ok"] = True
            self.assertEqual(util.fetch("https://fine.example.com/c"), b"x,y")   # other sites are not affected
            with mock.patch("time.time", return_value=util.time.time() + util.SILENT_FOR + 1):
                self.assertEqual(util.fetch("https://slow.example.com/d"), b"x,y")  # asked again later
            self.assertEqual(util.fetch("https://slow.example.com/e"), b"x,y")      # and a success clears it

    def test_retry_after_limits(self):
        self.assertEqual(util._retry_after(None), 300)
        self.assertEqual(util._retry_after("5"), 60)
        self.assertEqual(util._retry_after("99999"), 1800)
        self.assertEqual(util._retry_after("Wed, 21 Oct 2015 07:28:00 GMT"), 300)


class WriteTests(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_unchanged_content_is_not_written_again(self):
        stamp, size, wrote = build.write_json(self.dir, "news", {"built": "2026-12-09T15:00:00Z", "items": [1, 2]}, {})
        self.assertTrue(wrote)
        first = json.loads((self.dir / "news.json").read_text(encoding="utf-8"))
        self.assertEqual(first, {"built": "2026-12-09T15:00:00Z", "items": [1, 2]})
        self.assertEqual(size, (self.dir / "news.json").stat().st_size)
        again = build.write_json(self.dir, "news", {"built": "2026-12-09T15:01:00Z", "items": [1, 2]}, {"news": stamp})
        self.assertEqual(again, (stamp, size, False))  # only the time changed: the file is left as it was
        self.assertEqual(json.loads((self.dir / "news.json").read_text(encoding="utf-8"))["built"], "2026-12-09T15:00:00Z")
        s3, _, w3 = build.write_json(self.dir, "news", {"built": "2026-12-09T15:02:00Z", "items": [1, 2, 3]}, {"news": stamp})
        self.assertTrue(w3)
        self.assertNotEqual(s3, stamp)
        self.assertEqual(json.loads((self.dir / "news.json").read_text(encoding="utf-8"))["items"], [1, 2, 3])
        build.write_json(self.dir, "empty", {"built": "x"}, {})
        self.assertEqual(json.loads((self.dir / "empty.json").read_text(encoding="utf-8")), {"built": "x"})

    def test_odds_and_lens_are_reused_for_fifteen_minutes(self):
        now = at("2026-12-09T15:00")
        (self.dir / "odds.json").write_text(json.dumps({"built": "2026-12-09T14:50:00Z", "first_day": "1928-01-03"}), encoding="utf-8")
        prev = {"version": __version__, "files": {"odds": "abc"}}
        self.assertIsNotNone(build.reusable(self.dir, "odds", prev, now, "first_day"))
        self.assertIsNone(build.reusable(self.dir, "odds", prev, now + dt.timedelta(minutes=6), "first_day"))  # 16 minutes old
        self.assertIsNone(build.reusable(self.dir, "odds", {**prev, "version": "0.9"}, now, "first_day"))   # other version
        self.assertIsNone(build.reusable(self.dir, "odds", {"version": __version__}, now, "first_day"))     # no fingerprint
        self.assertIsNone(build.reusable(self.dir, "odds", prev, now, "k"))                                 # placeholder file
        self.assertIsNone(build.reusable(self.dir, "lens", prev, now, "first_month"))                       # missing file
        (self.dir / "odds.json").write_text(json.dumps({"built": "2026-12-09T04:59:00Z", "first_day": "1928"}), encoding="utf-8")
        self.assertIsNone(build.reusable(self.dir, "odds", prev, at("2026-12-09T05:05"), "first_day"))      # made the day before (ET)


class TodayCandleTests(unittest.TestCase):
    # 5-minute bars at 10:00, 10:05 and 10:10 a.m. ET on Dec 9, 2026
    T = int(at("2026-12-09T15:00").timestamp())
    I5 = [[T, 4.10, 4.12, 4.09, 4.11], [T + 300, 4.11, 4.20, 4.10, 4.18], [T + 600, 4.18, 4.19, 4.02, 4.05]]

    def test_today_bar_follows_the_live_bars(self):
        days = [["2026-12-08", 4.0, 4.1, 3.9, 4.05], ["2026-12-09", 4.06, 4.15, 4.05, 4.12]]
        out = yields.patch_today(days, self.I5, "2026-12-09")
        self.assertEqual(out[-1], ["2026-12-09", 4.06, 4.20, 4.02, 4.05])
        self.assertEqual(out[0], days[0])
        self.assertEqual(days[-1], ["2026-12-09", 4.06, 4.15, 4.05, 4.12])  # the input is not changed

    def test_new_session_gets_a_bar_and_old_sessions_are_left(self):
        days = [["2026-12-08", 4.0, 4.1, 3.9, 4.05]]
        self.assertEqual(yields.patch_today(days, self.I5, "2026-12-09")[-1], ["2026-12-09", 4.10, 4.20, 4.02, 4.05])
        done = [["2026-12-09", 4.06, 4.15, 4.05, 4.07]]
        self.assertEqual(yields.patch_today(done, self.I5, "2026-12-10"), done)  # yesterday's finished daily bar stands
        self.assertEqual(yields.patch_today([], self.I5, "2026-12-09"), [])
        self.assertEqual(yields.patch_today(days, [], "2026-12-09"), days)


class ProgramSettingsTests(unittest.TestCase):
    def setUp(self):
        from app import main
        self.main = main
        self.dir = Path(tempfile.mkdtemp())
        self.patches = [mock.patch.object(main, "SETTINGS", self.dir / "settings.json"),
                        mock.patch.object(main, "DATA", self.dir / "data")]
        for p in self.patches:
            p.start()
        (self.dir / "data").mkdir()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_old_setting_is_replaced_and_values_are_kept_in_range(self):
        m = self.main
        (self.dir / "settings.json").write_text(json.dumps({"refresh_minutes": 60, "sec_contact": "x"}), encoding="utf-8")
        self.assertEqual(m.load_settings()["refresh_every"], 1)  # version 1.0's hourly setting no longer applies
        api = m.Api(mock.Mock(wake=threading.Event()))
        s = api.set_settings({"refresh_every": 5})
        self.assertEqual((s["refresh_every"], s["sec_contact"]), (5, "x"))
        self.assertNotIn("refresh_minutes", json.loads((self.dir / "settings.json").read_text(encoding="utf-8")))
        self.assertEqual(api.set_settings({"refresh_every": 500})["refresh_every"], 60)
        self.assertEqual(api.set_settings({"refresh_every": "nonsense"})["refresh_every"], 1)
        self.assertEqual(api.set_settings({"refresh_every": float("nan")})["refresh_every"], 1)
        self.assertEqual(api.set_settings({"refresh_every": float("inf")})["refresh_every"], 1)
        self.assertEqual(api.set_settings({"refresh_every": 0.2})["refresh_every"], 1)
        got = api.get_settings()
        self.assertEqual(got["choices"], list(pace.CHOICES))
        self.assertIn(got["phase"], (pace.OPEN, pace.DAY, pace.QUIET))

    def test_refresh_is_due_by_the_pace(self):
        r = self.main.Refresher()
        self.assertTrue(r.due(1))  # no data yet
        (self.dir / "data" / "latest.json").write_text("{}", encoding="utf-8")
        self.assertFalse(r.due(5))  # data written just now (by a run before the window reopened)
        with mock.patch("time.time", return_value=r.finished + 10_000):
            r.started = r.finished = 9_000.0
            self.assertTrue(r.due(1))
        with mock.patch("time.time", return_value=9_030.0):
            r.started, r.finished = 9_000.0, 9_005.0
            self.assertFalse(r.due(1))  # 30 seconds after the last start
        with mock.patch("time.time", return_value=9_062.0):
            r.started, r.finished = 9_000.0, 9_058.0
            self.assertFalse(r.due(1))  # a slow run ended 4 seconds ago: rest first
        with mock.patch("time.time", return_value=8_000.0):
            r.started, r.finished = 9_000.0, 0.0
            self.assertTrue(r.due(1))  # the clock went back: refresh rather than wait


if __name__ == "__main__":
    unittest.main()
