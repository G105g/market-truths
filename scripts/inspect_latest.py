"""Print a readable summary of site/data/latest.json (developer aid)."""
import json
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
root = Path(__file__).resolve().parents[1]
d = json.loads((root / "site" / "data" / "latest.json").read_text(encoding="utf-8"))
what = sys.argv[1:] or ["missing", "health", "score", "tiles"]

if "missing" in what:
    for k, s in d["series"].items():
        if s.get("missing") or s.get("stale") or s.get("value") is None:
            print("SERIES", k, {x: s.get(x) for x in ("missing", "stale", "date", "age_days", "freq", "value", "value_note")})
if "health" in what:
    for r in d["health"]["sources"]:
        print("SOURCE", r)
    for c in d["health"]["checks"]:
        print("CHECK", c)
    bad = {k: v for k, v in d["health"]["feeds"].items() if not v["ok"] or v["items"] == 0}
    print("FEEDS not ok:", bad)
if "score" in what:
    sc = d["score"]
    print("OVERALL", sc["overall"], "4w", sc["overall_4w"], sc["counts"])
    for p in sc["pillars"]:
        print(f"  {p['title']:28} {p['score']!s:>4} {p['level']!s:9} 4w {p['score_4w']!s:>4} {p['trend']} ({p['coverage']})")
        for c in p["components"]:
            print(f"      - {c['label'][:52]:52} {c['text']:>14}  score {c['score']!s:>4}  4w {c['score_4w']!s:>4}")
if "tiles" in what:
    for t in d["tiles"]:
        print("TILE", {k: t.get(k) for k in ("label", "value", "num", "unit", "sub", "day", "off", "date")})
if "series" in what:
    for k, s in d["series"].items():
        print(f"{k:22} {s.get('date')} val={s.get('value')} prev={s.get('prev')} pct10={s.get('pct10')} since={s.get('since')} ann3={s.get('ann3')}")
if "markets" in what:
    for k, m in d["markets"].items():
        print(f"{k:10} {m['price']:>12} {m['date']} day={m['day']} y1={m['y1']} off={m['off_peak']} pk={m['peak_date']} base={m['base_kind']}")
if "news" in what:
    for c in d["top_stories"]:
        print(c["n_outlets"], c["outlets"][:6], "|", c["title"], "|", c["topics"], c["tone"])
if "calendar" in what:
    for e in d["calendar"]:
        print(e["date"], e["time_et"], e["title"], "|", e["source"])
if "misc" in what:
    for k in ("fed_range", "vol", "breadth200", "cftc", "curves", "fiscal", "equity_gdp", "baskets", "filings", "releases_25h", "changes_24h", "tone", "lens"):
        print(k, json.dumps(d.get(k), default=str)[:700])
