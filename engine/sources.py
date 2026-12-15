"""One fetch-and-parse function per public source. Keyless; honest User-Agent."""
from __future__ import annotations

import csv
import datetime as dt
import email.utils
import html
import io
import json
import os
import re
import threading
import time
import urllib.parse
import zlib
from concurrent.futures import ThreadPoolExecutor

from . import config, newsproc
from .util import Cache, FetchError, Health, et_offset, fetch, fetch_json, fetch_text, iso, utcnow

# ---------------------------------------------------------------- FRED (St. Louis Fed)


def parse_fred_csv(txt: str) -> list[list]:
    rows = []
    for line in txt.strip().splitlines()[1:]:
        d, _, v = line.partition(",")
        v = v.strip()
        if not v or v == ".":
            continue
        try:
            rows.append([d.strip(), float(v)])
        except ValueError:
            continue
    return rows


FRED_API = "https://api.stlouisfed.org/fred/series/observations"
FRED_CSV = "https://fred.stlouisfed.org/graph/fredgraph.csv"
FRED_API_GAP = 0.6  # seconds between API requests: about 100 a minute, under FRED's limit
_FRED_API_LOCK = threading.Lock()
_FRED_API_LAST = [0.0]


def fred_key() -> str | None:
    """A FRED API key from the MT_FRED_KEY setting (the cloud run's FRED_API_KEY secret), or None.
    FRED's download page does not answer GitHub's servers, so the cloud reads FRED through FRED's own API,
    which needs a free key; the Windows program uses the download page and needs none."""
    k = (os.environ.get("MT_FRED_KEY") or "").strip().lower()
    if not k:
        return None
    if not re.fullmatch(r"[a-z0-9]{32}", k):
        raise FetchError("the FRED API key setting is not 32 letters and digits")
    return k


def parse_fred_api(d: dict) -> list[list]:
    """Observations from FRED's API (series/observations, JSON) as [date, value] rows; "." marks a gap."""
    rows = []
    for o in (d or {}).get("observations", []):
        v = str(o.get("value", "")).strip()
        if not v or v == ".":
            continue
        try:
            rows.append([str(o["date"]), float(v)])
        except (KeyError, ValueError):
            continue
    return rows


def fred_rows(sid: str, start: str | None = None) -> list[list]:
    """One FRED series from start (all of it when None): through the API when a key is set, else the download page.
    The key goes only to api.stlouisfed.org and is never written to logs or data."""
    key = fred_key()
    if key:
        q = {"series_id": sid, "api_key": key, "file_type": "json"}
        if start:
            q["observation_start"] = start
        with _FRED_API_LOCK:  # one request at a time, spaced out
            wait = _FRED_API_LAST[0] + FRED_API_GAP - time.monotonic()
            if wait > 0:
                time.sleep(wait)
            _FRED_API_LAST[0] = time.monotonic()
        return parse_fred_api(fetch_json(f"{FRED_API}?{urllib.parse.urlencode(q)}", timeout=40))
    return parse_fred_csv(fetch_text(f"{FRED_CSV}?id={sid}" + (f"&cosd={start}" if start else "")))


def fred_ttl(now: dt.datetime) -> float:
    """Refresh often around 8:30-11:30 ET release windows on weekdays, otherwise every ~2 hours."""
    et = now + dt.timedelta(hours=et_offset(now))
    mins = et.hour * 60 + et.minute
    if et.weekday() < 5 and 8 * 60 + 25 <= mins <= 11 * 60 + 30:
        return 20
    if et.weekday() < 5 and 15 * 60 + 55 <= mins <= 17 * 60 + 30:  # H.15 and weekly Fed data in the afternoon
        return 30
    return 110


def load_fred(cache: Cache, health: Health, force: bool = False) -> tuple[dict, dict]:
    now = utcnow()
    start10 = (now - dt.timedelta(days=int(365.25 * 11))).date().isoformat()
    ttl = fred_ttl(now)

    def one(s: config.Series):
        start = "1947-01-01" if s.long else start10

        def get():
            rows = fred_rows(s.id, start)
            if not rows:
                raise FetchError("empty series")
            return rows
        data, stale = cache.get_or_fetch(f"fred/{s.id}", ttl, get, health, "FRED (St. Louis Fed)", force)
        return s.id, data, stale

    out, stale = {}, {}
    with ThreadPoolExecutor(max_workers=6) as ex:
        for sid, data, st in ex.map(one, config.FRED):
            if data:
                out[sid] = data
            stale[sid] = st or not data
    return out, stale


# ---------------------------------------------------------------- Yahoo Finance (prices)

def _spark(symbols: list[str], rng: str) -> dict:
    q = ",".join(urllib.parse.quote(s, safe="=.") for s in symbols)
    url = f"https://query1.finance.yahoo.com/v7/finance/spark?symbols={q}&range={rng}&interval=1d"
    d = fetch_json(url, timeout=40)
    out = {}
    for r in (d.get("spark") or {}).get("result") or []:
        resp = (r.get("response") or [{}])[0]
        meta = resp.get("meta") or {}
        ts = resp.get("timestamp") or []
        closes = ((resp.get("indicators") or {}).get("quote") or [{}])[0].get("close") or []
        off = meta.get("gmtoffset") or 0
        rows = []
        for t, c in zip(ts, closes):
            if c is None:
                continue
            day = (dt.datetime(1970, 1, 1, tzinfo=dt.timezone.utc) + dt.timedelta(seconds=t + off)).date().isoformat()
            if rows and rows[-1][0] == day:
                rows[-1][1] = round(c, 6)
            else:
                rows.append([day, round(c, 6)])
        out[r["symbol"]] = {
            "closes": rows,
            "price": meta.get("regularMarketPrice"),
            "time": meta.get("regularMarketTime"),
            "gmtoffset": off,
            "tz": meta.get("exchangeTimezoneName"),
            "currency": meta.get("currency"),
            "type": meta.get("instrumentType"),
            "first_trade": meta.get("firstTradeDate"),
        }
    if not out:
        raise FetchError("no symbols returned")
    return out


def load_yahoo(cache: Cache, health: Health, force: bool = False, live_ttl: float = 15) -> tuple[dict, bool]:
    """Three years of daily closes (kept 12 hours) and the latest prices (kept live_ttl minutes), 20 symbols a request."""
    symbols = [s for s, _, _ in config.MARKETS]
    chunks = [symbols[i:i + 20] for i in range(0, len(symbols), 20)]
    hist, live, stale = {}, {}, False
    for i, ch in enumerate(chunks):
        # keyed by the symbols themselves, so adding a name to the watchlist never serves another chunk's cached prices
        key = f"{i}_{zlib.crc32(','.join(ch).encode()):08x}"
        h, st1 = cache.get_or_fetch(f"yahoo/hist_{key}", 12 * 60, lambda ch=ch: _spark(ch, "3y"), health, "Yahoo Finance (prices)", force)
        lv, st2 = cache.get_or_fetch(f"yahoo/live_{key}", live_ttl, lambda ch=ch: _spark(ch, "5d"), health, "Yahoo Finance (prices)", force)
        hist.update(h or {})
        live.update(lv or {})
        stale = stale or st1 or st2
    merged = {}
    for s in symbols:
        h, lv = hist.get(s), live.get(s)
        if not h and not lv:
            continue
        base = dict(lv or h)
        rows = {d: c for d, c in (h or {}).get("closes", [])}
        for d, c in (lv or {}).get("closes", []):
            rows[d] = c
        base["closes"] = sorted([d, c] for d, c in rows.items())
        merged[s] = base
    return merged, stale


# ---------------------------------------------------------------- long history (Odds page)

HISTORY_FRED = ("BAA", "AAA", "FEDFUNDS", "GS10", "TB3MS",
                # for the narratives and the long lens: jobs, prices, oil, layoffs and the policy rate before 1954
                "PAYEMS", "UNRATE", "CPIAUCNS", "WTISPLC", "ICSA", "M13009USM156NNBR")
SHILLER_URL = "https://datahub.io/core/s-and-p-500/r/data.csv"  # a public mirror of Robert Shiller's monthly data (Yale)


def parse_shiller(txt: str) -> list[list]:
    """[date, long-term rate, CAPE, earnings, S&P 500 monthly average price, CPI] from Shiller's monthly table."""
    rows = []
    for r in csv.DictReader(io.StringIO(txt)):
        d = (r.get("Date") or "")[:10]
        if len(d) != 10:
            continue

        def f(k, lo=0.0, hi=1e9):
            try:
                v = float(r.get(k) or "")
            except ValueError:
                return None
            return v if lo < v < hi else None
        rows.append([d, f("Long Interest Rate", 0, 30), f("PE10", 0, 200), f("Earnings", 0, 1e5), f("SP500", 0, 1e6),
                     f("Consumer Price Index", 0, 1e4)])
    return rows


def load_shiller(cache: Cache, health: Health, force: bool = False) -> list[list]:
    def get():
        rows = parse_shiller(fetch_text(SHILLER_URL, timeout=40))
        if len(rows) < 1500 or rows[0][0] > "1872-01-01":
            raise FetchError(f"unexpected file: {len(rows)} rows")
        return rows
    rows, _ = cache.get_or_fetch("history/shiller", 7 * 24 * 60, get, health, "Robert Shiller data (Yale, via datahub.io)", force)
    return rows or []


def _chart_daily(symbol: str, period1: int) -> list[list]:
    """Every daily close Yahoo has for one symbol (the S&P 500 goes back to Dec 30, 1927)."""
    url = (f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(symbol, safe='')}"
           f"?period1={period1}&period2={int(utcnow().timestamp())}&interval=1d&includePrePost=false&events=")
    d = fetch_json(url, timeout=60)
    r = (((d.get("chart") or {}).get("result")) or [None])[0] or {}
    ts = r.get("timestamp") or []
    closes = (((r.get("indicators") or {}).get("quote") or [{}])[0]).get("close") or []
    off = (r.get("meta") or {}).get("gmtoffset") or 0
    rows: list[list] = []
    for t, c in zip(ts, closes):
        if c is None or c <= 0:
            continue
        day = (dt.datetime(1970, 1, 1, tzinfo=dt.timezone.utc) + dt.timedelta(seconds=t + off)).date().isoformat()
        if rows and rows[-1][0] == day:
            rows[-1][1] = round(c, 4)
        else:
            rows.append([day, round(c, 4)])
    if len(rows) < 1000:
        raise FetchError(f"only {len(rows)} daily closes returned")
    return rows


def load_history(cache: Cache, health: Health, force: bool = False) -> dict:
    """S&P 500 daily closes since 1927 and monthly Fed, Treasury and Moody's series since 1919.
    History changes slowly; the latest days come from the regular price fetch."""
    spx, stale = cache.get_or_fetch("history/GSPC_daily", 24 * 60, lambda: _chart_daily("^GSPC", -1330000000),
                                    health, "Yahoo Finance (history since 1927)", force)
    fred = {}
    for sid in HISTORY_FRED:
        def get(sid=sid):
            rows = fred_rows(sid, "1919-01-01")
            if not rows:
                raise FetchError("empty series")
            return rows
        rows, st = cache.get_or_fetch(f"history/fred_{sid}", 12 * 60, get, health, "FRED (St. Louis Fed)", force)
        if rows:
            fred[sid] = rows
        stale = stale or st
    ixic, _ = cache.get_or_fetch("history/IXIC_daily", 24 * 60, lambda: _chart_daily("^IXIC", 0),
                                 health, "Yahoo Finance (history since 1927)", force)
    return {"spx": spx or [], "fred": fred, "stale": stale, "shiller": load_shiller(cache, health, force), "ixic": ixic or []}


# ---------------------------------------------------------------- Cboe volatility indexes

CBOE = {
    "VIX": "https://cdn.cboe.com/api/global/us_indices/daily_prices/VIX_History.csv",
    "VIX3M": "https://cdn.cboe.com/api/global/us_indices/daily_prices/VIX3M_History.csv",
    "VVIX": "https://cdn.cboe.com/api/global/us_indices/daily_prices/VVIX_History.csv",
    "SKEW": "https://cdn.cboe.com/api/global/us_indices/daily_prices/SKEW_History.csv",
}


def parse_cboe_csv(txt: str, since: str) -> list[list]:
    rows = []
    rd = csv.reader(io.StringIO(txt))
    head = next(rd, None)
    if not head:
        return rows
    col = len(head) - 1  # close is the last column (CLOSE, VVIX or SKEW)
    for r in rd:
        if len(r) <= col:
            continue
        try:
            m, d, y = r[0].split("/")
            day = f"{int(y):04d}-{int(m):02d}-{int(d):02d}"
            v = float(r[col])
        except ValueError:
            continue
        if day >= since and v > 0:
            rows.append([day, v])
    rows.sort()
    return rows


def load_cboe(cache: Cache, health: Health, force: bool = False) -> dict:
    since = (utcnow() - dt.timedelta(days=int(365.25 * 11))).date().isoformat()
    out = {}
    for name, url in CBOE.items():
        data, _ = cache.get_or_fetch(f"cboe/{name}", 60, lambda url=url: parse_cboe_csv(fetch_text(url), since), health, "Cboe volatility indexes", force)
        if data:
            out[name] = data
    return out


# ---------------------------------------------------------------- New York Fed (EFFR, SOFR, reverse repo)

def load_nyfed(cache: Cache, health: Health, force: bool = False) -> dict:
    def rates():
        e = fetch_json("https://markets.newyorkfed.org/api/rates/unsecured/effr/last/5.json")["refRates"]
        s = fetch_json("https://markets.newyorkfed.org/api/rates/secured/sofr/last/5.json")["refRates"]
        return {"EFFR": [[r["effectiveDate"], r["percentRate"]] for r in e],
                "SOFR": [[r["effectiveDate"], r["percentRate"]] for r in s]}
    data, _ = cache.get_or_fetch("nyfed/rates", 60, rates, health, "New York Fed rates", force)
    return data or {}


# ---------------------------------------------------------------- US Treasury

TENORS = ["1 Mo", "2 Mo", "3 Mo", "4 Mo", "6 Mo", "1 Yr", "2 Yr", "3 Yr", "5 Yr", "7 Yr", "10 Yr", "20 Yr", "30 Yr"]


def parse_treasury_curve(txt: str) -> list[dict]:
    rd = csv.DictReader(io.StringIO(txt))
    out = []
    for r in rd:
        try:
            m, d, y = r["Date"].split("/")
        except (KeyError, ValueError):
            continue
        pts = {}
        for t in TENORS:
            v = (r.get(t) or "").strip()
            if v:
                try:
                    pts[t] = float(v)
                except ValueError:
                    pass
        out.append({"date": f"{y}-{m}-{d}", "y": pts})
    out.sort(key=lambda x: x["date"])
    return out


def load_treasury(cache: Cache, health: Health, force: bool = False) -> dict:
    yr = utcnow().year

    def curve():
        rows = []
        for y in (yr - 1, yr):
            url = ("https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/"
                   f"{y}/all?type=daily_treasury_yield_curve&field_tdr_date_value={y}&page&_format=csv")
            rows += parse_treasury_curve(fetch_text(url))
        if not rows:
            raise FetchError("empty yield curve")
        return rows

    def fiscal():
        base = "https://api.fiscaldata.treasury.gov/services/api/fiscal_service/"
        debt = fetch_json(base + "v2/accounting/od/debt_to_penny?sort=-record_date&page[size]=400")["data"]
        rate = fetch_json(base + "v2/accounting/od/avg_interest_rates?filter=security_desc:eq:Total%20Marketable&sort=-record_date&page[size]=40")["data"]
        return {
            "debt": [[r["record_date"], float(r["tot_pub_debt_out_amt"])] for r in debt],
            "avg_rate": [[r["record_date"], float(r["avg_interest_rate_amt"])] for r in rate],
        }
    c, _ = cache.get_or_fetch("treasury/curve", 120, curve, health, "US Treasury yield curve", force)
    f, _ = cache.get_or_fetch("treasury/fiscal", 720, fiscal, health, "US Treasury fiscal data", force)
    return {"curve": c or [], "fiscal": f or {}}


# ---------------------------------------------------------------- FDIC bank failures

def parse_fdic_list(raw: bytes) -> list[dict]:
    txt = raw.decode("cp1252", "replace").replace("\xa0", " ")
    rd = csv.reader(io.StringIO(txt))
    head = [h.strip() for h in next(rd)]
    idx = {h: i for i, h in enumerate(head)}
    out = []
    for r in rd:
        if len(r) < len(head):
            continue
        try:
            closed = dt.datetime.strptime(r[idx["Closing Date"]].strip(), "%d-%b-%y").date()
        except (KeyError, ValueError):
            continue
        out.append({
            "bank": r[idx["Bank Name"]].strip(), "city": r[idx["City"]].strip(), "state": r[idx["State"]].strip(),
            "cert": r[idx["Cert"]].strip(), "acquirer": r[idx["Acquiring Institution"]].strip(), "closed": closed.isoformat(),
        })
    out.sort(key=lambda x: x["closed"], reverse=True)
    return out


FDIC_API = "https://api.fdic.gov/banks/failures"
KEEP_CAPS = {"FSB", "SSB", "NA", "USA", "LLC", "FSA", "II", "III", "IV"}
SMALL_WORDS = {"and", "of", "the", "in", "at", "for"}


def bank_case(name: str | None) -> str:
    """'FIRST-CITIZENS BANK&TRUST CO' -> 'First-Citizens Bank & Trust Co' (the FDIC API spells names in capitals)."""
    s = re.sub(r"\s*&\s*", " & ", (name or "").strip())

    def word(m):
        w = m.group(0)
        if w.upper() in KEEP_CAPS:
            return w
        return w.lower() if m.start() > 0 and w.lower() in SMALL_WORDS else w.capitalize()
    return re.sub(r"[A-Za-z]+", word, s)


def parse_fdic_api(rows: list[dict]) -> list[dict]:
    """BankFind failure records -> the same rows the FDIC's downloadable list gave, newest first."""
    out = []
    for r in rows or []:
        d = r.get("data", r)
        try:
            closed = dt.datetime.strptime(str(d.get("FAILDATE")), "%m/%d/%Y").date()
        except ValueError:
            continue
        city, _, st = (d.get("CITYST") or "").partition(",")
        out.append({"bank": bank_case(d.get("NAME")), "city": bank_case(d.get("CITY") or city),
                    "state": (d.get("PSTALP") or st).strip(), "cert": str(d.get("CERT") or ""),
                    "acquirer": bank_case(d.get("BIDNAME")), "closed": closed.isoformat()})
    out.sort(key=lambda x: x["closed"], reverse=True)
    return out


def load_fdic(cache: Cache, health: Health, force: bool = False) -> dict:
    """US bank failures from the FDIC's BankFind API: the bank, where and when, who took it over, and its size and
    estimated cost to the deposit insurance fund once the FDIC publishes them. (The FDIC's downloadable list now
    refuses automated requests, so it is no longer used.)"""
    yr = utcnow().year

    def api():
        url = (f"{FDIC_API}?filters=FAILYR%3A%5B{yr - 3}%20TO%20{yr}%5D&limit=200&sort_by=FAILDATE&sort_order=DESC"
               "&fields=CERT,NAME,CITY,CITYST,PSTALP,FAILDATE,QBFASSET,QBFDEP,COST,BIDNAME")
        return fetch_json(url).get("data") or []
    rows, _ = cache.get_or_fetch("fdic/failures", 360, api, health, "FDIC BankFind API", force)
    rows = rows or []
    return {"list": parse_fdic_api(rows), "details": {str(r["data"].get("CERT")): r["data"] for r in rows if r.get("data")}}


# ---------------------------------------------------------------- CFTC positioning (Traders in Financial Futures)

CFTC_MARKETS = {"13874A": "S&P 500 e-mini", "209742": "Nasdaq-100 e-mini", "043602": "10-year Treasury note", "042601": "2-year Treasury note"}


def load_cftc(cache: Cache, health: Health, force: bool = False) -> dict:
    def get():
        out = {}
        for code, name in CFTC_MARKETS.items():
            url = ("https://publicreporting.cftc.gov/resource/gpe5-46if.json?$where=cftc_contract_market_code=%27"
                   f"{code}%27&$order=report_date_as_yyyy_mm_dd%20DESC&$limit=160")
            rows = fetch_json(url)
            out[code] = {"name": name, "rows": [{
                "date": r["report_date_as_yyyy_mm_dd"][:10],
                "oi": float(r.get("open_interest_all") or 0),
                "lev_long": float(r.get("lev_money_positions_long") or 0),
                "lev_short": float(r.get("lev_money_positions_short") or 0),
                "am_long": float(r.get("asset_mgr_positions_long") or 0),
                "am_short": float(r.get("asset_mgr_positions_short") or 0),
            } for r in rows][::-1]}
        return out
    data, _ = cache.get_or_fetch("cftc/tff", 720, get, health, "CFTC positioning", force)
    return data or {}


# ---------------------------------------------------------------- Federal Reserve FOMC calendar

MONTHS = {m: i for i, m in enumerate(["january", "february", "march", "april", "may", "june", "july", "august",
                                        "september", "october", "november", "december"], 1)}
MON3 = {k[:3]: v for k, v in MONTHS.items()}


def parse_fomc(page: str) -> list[dict]:
    out = []
    parts = re.split(r"(\d{4}) FOMC Meetings", page)
    for i in range(1, len(parts) - 1, 2):
        year = int(parts[i])
        seg = parts[i + 1]
        months = re.findall(r'fomc-meeting__month[^>]*>\s*(?:<strong>)?\s*([^<]+?)\s*<', seg)
        days = re.findall(r'fomc-meeting__date[^>]*>\s*([^<]+?)\s*<', seg)
        for mtxt, dtxt in zip(months, days):
            if "notation" in dtxt.lower() or "unscheduled" in dtxt.lower():
                continue
            sep = "*" in dtxt
            ms = [MON3.get(x.strip().lower()[:3]) for x in mtxt.split("/")]
            nums = [int(x) for x in re.findall(r"\d+", dtxt)]
            if not nums or not ms[0]:
                continue
            m_end = ms[-1] if len(ms) > 1 else ms[0]
            d_end = nums[-1]
            m_start, d_start = ms[0], nums[0]
            try:
                start = dt.date(year, m_start, d_start)
                end = dt.date(year + (1 if m_end < m_start else 0), m_end, d_end)
            except ValueError:
                continue
            out.append({"start": start.isoformat(), "end": end.isoformat(), "sep": sep})
    uniq = {e["end"]: e for e in out}
    return sorted(uniq.values(), key=lambda e: e["end"])


def load_fomc(cache: Cache, health: Health, force: bool = False) -> list[dict]:
    def get():
        rows = parse_fomc(fetch_text("https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm"))
        if not rows:
            raise FetchError("no meetings parsed")
        return rows
    data, _ = cache.get_or_fetch("fed/fomc", 24 * 60, get, health, "Federal Reserve FOMC calendar", force)
    return data or []


# ---------------------------------------------------------------- BEA release calendar (iCalendar)

def parse_ics(txt: str) -> list[dict]:
    txt = re.sub(r"\r?\n[ \t]", "", txt)
    out = []
    for block in re.findall(r"BEGIN:VEVENT(.*?)END:VEVENT", txt, re.S):
        m = re.search(r"^DTSTART(?:;TZID=([^:]+))?(?:;VALUE=DATE)?:(\d{8})(?:T(\d{6})(Z?))?", block, re.M)
        s = re.search(r"^SUMMARY:(.*)$", block, re.M)
        if not m or not s:
            continue
        tzid, ymd, hms, z = m.groups()
        day = dt.date(int(ymd[:4]), int(ymd[4:6]), int(ymd[6:]))
        hh = mm = None
        if hms:
            hh, mm = int(hms[:2]), int(hms[2:4])
            if z:  # UTC -> ET wall clock
                t = dt.datetime(day.year, day.month, day.day, hh, mm, tzinfo=dt.timezone.utc)
                t = t + dt.timedelta(hours=et_offset(t))
                day, hh, mm = t.date(), t.hour, t.minute
        title = s.group(1).strip().replace("\\,", ",").replace("\\;", ";")
        out.append({"date": day.isoformat(), "time": f"{hh:02d}:{mm:02d}" if hh is not None else None, "title": title})
    return out


def load_bea(cache: Cache, health: Health, force: bool = False) -> list[dict]:
    def get():
        rows = parse_ics(fetch_text("https://www.bea.gov/news/schedule/ics/online-calendar-subscription.ics"))
        if not rows:
            raise FetchError("no events parsed")
        return rows
    data, _ = cache.get_or_fetch("bea/ics", 24 * 60, get, health, "BEA release calendar", force)
    return data or []


# ---------------------------------------------------------------- RSS / Atom headlines

def _clean(s: str) -> str:
    s = re.sub(r"<!\[CDATA\[(.*?)\]\]>", r"\1", s, flags=re.S)
    s = re.sub(r"<[^>]+>", " ", s)
    s = html.unescape(html.unescape(s))
    return re.sub(r"\s+", " ", s).strip()


def _when(s: str | None) -> dt.datetime | None:
    if not s:
        return None
    s = _clean(s)
    try:
        t = email.utils.parsedate_to_datetime(s)
    except (TypeError, ValueError, IndexError):
        try:
            t = dt.datetime.fromisoformat(s.replace("Z", "+00:00"))
        except ValueError:
            return None
    if t.tzinfo is None:
        t = t.replace(tzinfo=dt.timezone.utc)
    return t.astimezone(dt.timezone.utc)


def parse_feed(raw: bytes) -> list[dict]:
    txt = raw.decode("utf-8", "replace")
    blocks = re.findall(r"<item\b.*?</item>", txt, re.S) or re.findall(r"<entry\b.*?</entry>", txt, re.S)
    out = []
    for b in blocks:
        t = re.search(r"<title\b[^>]*>(.*?)</title>", b, re.S)
        if not t:
            continue
        title = _clean(t.group(1))
        link = None
        m = re.search(r"<link\b[^>]*>(.*?)</link>", b, re.S)
        if m and _clean(m.group(1)).startswith("http"):
            link = _clean(m.group(1))
        else:
            m = re.search(r'<link\b[^>]*href="([^"]+)"', b)
            link = html.unescape(m.group(1)) if m else None
        d = None
        for tag in ("pubDate", "dc:date", "published", "updated"):
            m = re.search(rf"<{tag}\b[^>]*>(.*?)</{tag}>", b, re.S)
            if m:
                d = _when(m.group(1))
                if d:
                    break
        src = re.search(r"<source\b[^>]*>(.*?)</source>", b, re.S)
        if title and link:
            out.append({"title": title[:300], "link": link, "time": iso(d) if d else None,
                        "source": _clean(src.group(1)) if src else None})
    return out


def load_feeds(cache: Cache, health: Health, force: bool = False, ttl: float = 25) -> list[dict]:
    jobs = [(k, outlet, url, kind) for k, outlet, url, kind in config.FEEDS]
    jobs += [(k, None, url, "aggregator") for k, url in config.GOOGLE_NEWS]

    def one(job):
        key, outlet, url, kind = job
        data, stale = cache.get_or_fetch(f"news/{key}", ttl, lambda: parse_feed(fetch(url, timeout=12, retries=1)), health, "News feeds", force)
        items = []
        for it in data or []:
            o = outlet
            title = it["title"]
            if kind == "aggregator":  # Google News: outlet comes from <source>, title ends " - Outlet"
                o = newsproc.outlet_name(it.get("source") or (title.rsplit(" - ", 1)[1] if " - " in title else "Google News"))
                if " - " in title:
                    title = title.rsplit(" - ", 1)[0]
            items.append({**it, "title": title, "outlet": o, "feed": key, "kind": kind})
        return items, key, outlet or "Google News", bool(data), stale

    out, status = [], {}
    with ThreadPoolExecutor(max_workers=8) as ex:
        for items, key, outlet, ok, stale in ex.map(one, jobs):
            out += items
            status[key] = {"ok": ok, "stale": stale, "items": len(items), "outlet": outlet}
    return out, status


# ---------------------------------------------------------------- Federal Reserve Board calendar

def load_fedcal(cache: Cache, health: Health, force: bool = False) -> list[dict]:
    """Speeches, testimony, minutes, Beige Book and statistical releases from the Board's public calendar feed."""
    def get():
        d = json.loads(fetch("https://www.federalreserve.gov/json/calendar.json", timeout=30).decode("utf-8-sig"))
        cut = (utcnow() - dt.timedelta(days=45)).strftime("%Y-%m")
        ev = [e for e in d.get("events", []) if (e.get("month") or "") >= cut]
        if not ev:
            raise FetchError("no events for the current month")
        return ev
    data, _ = cache.get_or_fetch("fed/calendar", 180, get, health, "Federal Reserve (calendar)", force)
    return data or []


# ---------------------------------------------------------------- SEC EDGAR filings watch (optional)

def load_sec(cache: Cache, health: Health, contact: str | None, force: bool = False) -> dict:
    if not contact:
        return {"enabled": False, "companies": []}
    hdr = {"User-Agent": f"MarketTruths/1.0 {contact}"}

    def tickers():
        d = json.loads(fetch("https://www.sec.gov/files/company_tickers.json", headers=hdr))
        return {v["ticker"].upper(): str(v["cik_str"]).zfill(10) for v in d.values()}
    tmap, _ = cache.get_or_fetch("sec/tickers", 7 * 24 * 60, tickers, health, "SEC EDGAR", force)
    tmap = tmap or {}

    def one(tk):
        cik = tmap.get(tk)
        if not cik:
            return None

        def get():
            d = json.loads(fetch(f"https://data.sec.gov/submissions/CIK{cik}.json", headers=hdr))
            r = d["filings"]["recent"]
            keep = []
            for i in range(min(len(r["form"]), 120)):
                keep.append({"form": r["form"][i], "date": r["filingDate"][i], "items": r.get("items", [""] * 999)[i],
                             "acc": r["accessionNumber"][i], "doc": r["primaryDocument"][i],
                             "period": (r.get("reportDate") or [""] * 999)[i]})
            return {"name": d.get("name"), "cik": cik, "filings": keep}
        data, _ = cache.get_or_fetch(f"sec/{tk}", 6 * 60, get, health, "SEC EDGAR", force)
        return (tk, data) if data else None

    out = []
    with ThreadPoolExecutor(max_workers=4) as ex:  # SEC asks for at most 10 requests a second
        for r in ex.map(one, config.SEC_WATCH):
            if r:
                out.append({"ticker": r[0], **r[1]})
    return {"enabled": True, "companies": out}
