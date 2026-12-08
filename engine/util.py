"""Networking, caching, time and health helpers shared by every source."""
from __future__ import annotations

import datetime as dt
import gzip
import json
import os
import threading
import time
import urllib.error
import urllib.request
import zlib
from pathlib import Path

from . import __version__

UA = f"MarketTruths/{__version__} (open-source market dashboard)"


class FetchError(Exception):
    """A source could not be fetched."""


def fetch(url: str, *, timeout: float = 25, retries: int = 2, headers: dict | None = None) -> bytes:
    """GET a URL with an honest User-Agent, gzip support and polite retries."""
    hdr = {"User-Agent": UA, "Accept-Encoding": "gzip"}  # FRED stalls on "gzip, deflate"
    if headers:
        hdr.update(headers)
    last: Exception = FetchError("no attempt")
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(url, headers=hdr)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                body = r.read()
                enc = (r.headers.get("Content-Encoding") or "").lower()
                if enc == "gzip":
                    body = gzip.decompress(body)
                elif enc == "deflate":
                    body = zlib.decompress(body)
                return body
        except urllib.error.HTTPError as e:
            last = FetchError(f"HTTP {e.code}")
            if e.code in (400, 401, 403, 404, 410):
                break
        except Exception as e:  # noqa: BLE001 - network errors vary by platform
            last = FetchError(f"{type(e).__name__}: {str(e)[:120]}")
        if attempt < retries:
            time.sleep(1.5 * (attempt + 1))
    raise last


def fetch_json(url: str, **kw):
    return json.loads(fetch(url, **kw).decode("utf-8", "replace"))


def fetch_text(url: str, encoding: str = "utf-8", **kw) -> str:
    return fetch(url, **kw).decode(encoding, "replace")


# ---------------------------------------------------------------- time

def utcnow() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0)


def _nth_weekday(year: int, month: int, weekday: int, n: int) -> dt.date:
    d = dt.date(year, month, 1)
    return d + dt.timedelta(days=(weekday - d.weekday()) % 7 + 7 * (n - 1))


def et_offset(utc: dt.datetime) -> int:
    """US Eastern offset in hours (-4 in daylight time, -5 otherwise)."""
    naive = utc.astimezone(dt.timezone.utc).replace(tzinfo=None)
    start = dt.datetime.combine(_nth_weekday(naive.year, 3, 6, 2), dt.time(7))
    end = dt.datetime.combine(_nth_weekday(naive.year, 11, 6, 1), dt.time(6))
    return -4 if start <= naive < end else -5


def to_et(utc: dt.datetime) -> dt.datetime:
    off = et_offset(utc)
    return utc.astimezone(dt.timezone(dt.timedelta(hours=off)))


def et_to_utc(day: dt.date, hh: int, mm: int) -> dt.datetime:
    """A wall-clock Eastern time on a date, as UTC."""
    guess = dt.datetime(day.year, day.month, day.day, hh, mm, tzinfo=dt.timezone.utc)
    off = et_offset(guess + dt.timedelta(hours=5))
    return (guess - dt.timedelta(hours=off)).replace(tzinfo=dt.timezone.utc)


def iso(t: dt.datetime | None) -> str | None:
    return t.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ") if t else None


def parse_iso(s: str | None) -> dt.datetime | None:
    if not s:
        return None
    return dt.datetime.fromisoformat(s.replace("Z", "+00:00"))


# ---------------------------------------------------------------- cache

class Cache:
    """Small JSON file cache; each entry remembers when it was fetched."""

    def __init__(self, root: str | os.PathLike):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()

    def path(self, key: str) -> Path:
        p = self.root / (key.replace(":", "_") + ".json")
        p.parent.mkdir(parents=True, exist_ok=True)
        return p

    def load(self, key: str):
        p = self.path(key)
        if not p.exists():
            return None
        try:
            return json.loads(p.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None

    def save(self, key: str, value) -> None:
        p = self.path(key)
        tmp = p.with_suffix(".tmp")
        tmp.write_text(json.dumps(value, separators=(",", ":")), encoding="utf-8")
        os.replace(tmp, p)

    def age_minutes(self, entry) -> float | None:
        if not entry or "fetched" not in entry:
            return None
        t = parse_iso(entry["fetched"])
        return (utcnow() - t).total_seconds() / 60 if t else None

    def get_or_fetch(self, key: str, ttl_min: float, fn, health: "Health", source: str, force: bool = False):
        """Return (payload, stale_flag). Falls back to the last good copy when a fetch fails."""
        entry = self.load(key)
        age = self.age_minutes(entry)
        if entry is not None and age is not None and age < ttl_min and not force:
            health.record(source, True, 0, "cached", fetched=entry.get("fetched"), cached=True)
            return entry["data"], False
        t0 = time.time()
        try:
            data = fn()
            entry = {"fetched": iso(utcnow()), "data": data}
            self.save(key, entry)
            health.record(source, True, int((time.time() - t0) * 1000), "", fetched=entry["fetched"])
            return data, False
        except Exception as e:  # noqa: BLE001 - any failure keeps the last good copy
            ms = int((time.time() - t0) * 1000)
            if entry is not None:
                health.record(source, False, ms, f"{e} (using copy from {entry.get('fetched')})", fetched=entry.get("fetched"))
                return entry["data"], True
            health.record(source, False, ms, str(e))
            return None, True


# ---------------------------------------------------------------- health

class Health:
    """Collects one status row per source for the Sources & Health page."""

    def __init__(self):
        self.rows: dict[str, dict] = {}
        self.checks: list[dict] = []
        self._lock = threading.Lock()

    def record(self, source: str, ok: bool, ms: int, detail: str = "", fetched: str | None = None, cached: bool = False):
        with self._lock:
            prev = self.rows.get(source)
            row = {"source": source, "ok": ok, "ms": ms, "detail": detail, "fetched": fetched, "cached": cached}
            if prev:  # a source made of many requests: fail if any part failed
                row["ok"] = prev["ok"] and ok
                row["ms"] = max(prev["ms"], ms)
                row["parts"] = prev.get("parts", 1) + 1
                row["failed_parts"] = prev.get("failed_parts", 0) + (0 if ok else 1)
                row["cached"] = prev.get("cached", False) and cached
                if not ok and detail:
                    row["detail"] = detail
                elif not prev["ok"] or not detail:
                    row["detail"] = prev["detail"]
                fs = [f for f in (prev.get("fetched"), fetched) if f]
                row["fetched"] = min(fs) if fs else None
            else:
                row["parts"] = 1
                row["failed_parts"] = 0 if ok else 1
            self.rows[source] = row

    def check(self, name: str, ok: bool, detail: str):
        with self._lock:
            self.checks.append({"check": name, "ok": ok, "detail": detail})

    def summary(self) -> dict:
        rows = []
        for r in sorted(self.rows.values(), key=lambda r: r["source"]):
            r = dict(r)
            # A source made of many requests (41 news feeds, 71 FRED series) still counts as answering
            # when at most a quarter of its parts failed; those parts keep their last good copy.
            if r.get("parts", 1) > 1 and 0 < r.get("failed_parts", 0) <= r["parts"] / 4:
                r["ok"], r["partial"] = True, True
            rows.append(r)
        return {
            "sources": rows,
            "checks": self.checks,
            "ok": sum(1 for r in rows if r["ok"]),
            "partial": sum(1 for r in rows if r.get("partial")),
            "failed": sum(1 for r in rows if not r["ok"]),
        }
