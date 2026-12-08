"""SEC filings watch: late-filing notices, red-flag 8-K items and overdue periodic reports."""
from __future__ import annotations

import datetime as dt

from . import config


def doc_url(cik: str, acc: str, doc: str) -> str:
    return f"https://www.sec.gov/Archives/edgar/data/{int(cik)}/{acc.replace('-', '')}/{doc}"


def analyze(sec: dict, today: dt.date) -> dict:
    if not sec.get("enabled"):
        return {"enabled": False, "flags": [], "late": 0, "companies": 0}
    flags, late_tickers = [], set()
    for c in sec.get("companies", []):
        tk, name, cik = c["ticker"], c.get("name") or c["ticker"], c.get("cik")
        periodic = None
        for f in c.get("filings", []):
            d = dt.date.fromisoformat(f["date"])
            age = (today - d).days
            form = f["form"]
            if form in ("10-Q", "10-K", "20-F", "40-F") and periodic is None:
                periodic = d
            if form in ("NT 10-Q", "NT 10-K") and age <= 120:
                late_tickers.add(tk)
                flags.append({"ticker": tk, "company": name, "date": f["date"], "form": form, "kind": "late",
                              "text": "Late-filing notice: the periodic report was not filed on time", "url": doc_url(cik, f["acc"], f["doc"])})
            if form in ("8-K", "8-K/A") and age <= 30:
                for item in (f.get("items") or "").split(","):
                    item = item.strip()
                    if item in config.SEC_8K_ITEMS:
                        flags.append({"ticker": tk, "company": name, "date": f["date"], "form": f"{form} item {item}",
                                      "kind": "8-K", "text": config.SEC_8K_ITEMS[item], "url": doc_url(cik, f["acc"], f["doc"])})
        if periodic and (today - periodic).days > 110:
            flags.append({"ticker": tk, "company": name, "date": periodic.isoformat(), "form": "10-Q/10-K", "kind": "overdue",
                          "text": f"No 10-Q or 10-K filed in {(today - periodic).days} days", "url": None})
    flags.sort(key=lambda x: x["date"], reverse=True)
    return {"enabled": True, "flags": flags, "late": len(late_tickers), "companies": len(sec.get("companies", []))}
