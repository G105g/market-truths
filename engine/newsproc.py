"""Headlines from many outlets: group the same story, tag topics, score tone. Rules only, no AI.

Grouping: each story is keyed to its first headline. A later headline joins a story when it shares at
least three significant words with that first headline, at least one of them uncommon across the
whole batch, the shared words make up at least 60% of the shorter headline, and they make up at
least a quarter of both headlines' words together. Otherwise it starts a new story.
Tone: counts of words from finance-specific negative, positive and uncertainty lists in the spirit
of Loughran and McDonald (2011), which avoid general-purpose words that are neutral in finance
(for example "liability", "tax" or "cost"). The lists below are the whole method.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import re
from collections import Counter, defaultdict

STOP = set("""a about above after again against all also am an and any are as at be because been before being below between both
but by can could did do does doing down during each few for from further had has have having he her here hers him his how i if in
into is it its itself just me more most my no nor not now of off on once only or other our out over own same she should so some
such than that the their them then there these they this those through to too under until up very was we were what when where
which while who whom why will with would you your yours says said say report reports reported update updates live news today
week weeks day days new year years us u.s. amid could may might via what's here's how why first last next one two three per
stock stocks market markets shares share price prices investor investors analyst analysts""".split())

TOPICS = {
    "Fed": r"\bfed\b|federal reserve|fomc|\bwarsh\b|\bwaller\b|rate (hike|cut|decision)|interest rates?|central bank|monetary policy|dot plot",
    "Inflation": r"inflation|\bcpi\b|\bpce\b|consumer prices|price index|\bppi\b|sticky",
    "Jobs": r"\bjobs?\b|payrolls?|unemployment|jobless|labor market|hiring|layoffs?|job openings|\bjolts\b",
    "Rates": r"treasur(y|ies)|bond (market|yields?)|yields?\b|10-year|30-year|mortgage rates?|term premium",
    "Credit": (r"private credit|\bcredit\b|\bdefault(s|ed)?\b|\bbdcs?\b|high-yield|\bjunk\b|leveraged loans?|credit spreads?|"
               r"bond spreads?|(credit|debt) ratings?|rating (cut|downgrade)|moody's|\bfitch\b|s&p global ratings|\bdebt\b|"
               r"bankrupt|chapter 11|delinquen|refinanc"),
    "Banks": r"\bbanks?\b|banking|fdic|deposits?|bank failure|regional lender|lender",
    "AI": r"\bai\b|artificial intelligence|openai|anthropic|nvidia|data cent(er|re)s?|\bgpus?\b|coreweave|hyperscaler|chatgpt|capex|oracle",
    "Memory and chips": r"memory|\bdram\b|\bnand\b|\bhbm\b|micron|sk hynix|samsung|sandisk|kioxia|western digital|seagate|semiconductor|chips?\b|chipmakers?|tsmc|broadcom|\bamd\b|asml",
    "Energy": r"\boil\b|brent|crude|opec|hormuz|natural gas|\blng\b|gasoline|gas prices|energy prices",
    "Geopolitics": r"\biran\b|israel|\bwar\b|ukraine|russia|china|taiwan|sanction|tariffs?|trade war|missile|strike",
    "IPOs and supply": r"\bipos?\b|listing|lock-?up|share sale|offering|debut",
    "Crypto": r"bitcoin|crypto|\bether\b|ethereum|stablecoin",
    "Housing": r"housing|home sales|homebuilder|home prices|mortgage",
    "Earnings": r"earnings|quarterly results|revenue|guidance|profit|outlook",
}
TOPIC_RE = {k: re.compile(v, re.I) for k, v in TOPICS.items()}

NEG = set("""loss losses lose losing lost decline declines declined declining drop drops dropped plunge plunges plunged plunging
slump slumps slumped tumble tumbles tumbled sink sinks sank slide slides slid fall falls fell falling crash crashes crashed
selloff sell-off rout routs turmoil crisis crises default defaults defaulted bankrupt bankruptcy insolvent insolvency
failure failures fail fails failed collapse collapses collapsed downgrade downgrades downgraded weak weaker weakest weakness
weakening slowdown slowing slow slower recession contraction contracts contracted shrink shrinks shrank shrinking
miss misses missed shortfall deficit deficits warning warns warned warn fear fears feared panic stress stressed strain
strains pressure pressures probe investigation lawsuit lawsuits fraud penalty penalties fine fined sanctions halt halted
suspend suspended suspends delay delays delayed late cut cuts cutting layoffs layoff job-cuts losses worst worse worsen
worsening concern concerns worried worry worries risk risks risky threat threats threaten threatens volatile volatility
glut oversupply bubble overvalued delinquent delinquency delinquencies impairment writedown write-down restatement
weaknesses unrest war strike strikes attack attacks closure closures shutdown""".split())
POS = set("""gain gains gained gaining rise rises rose rising rally rallies rallied surge surges surged soar soars soared
jump jumps jumped climb climbs climbed rebound rebounds rebounded recover recovers recovered recovery boom booming
strong stronger strongest strength record records beat beats exceeded exceeds outperform outperforms upgrade upgrades
upgraded growth grow grows grew expand expands expansion improve improves improved improvement profit profits profitable
optimism optimistic confidence confident resilient resilience robust boost boosts boosted win wins success successful
stable stabilize stabilizes eases eased easing relief""".split())
UNC = set("""uncertain uncertainty uncertainties unclear may might could possibly perhaps doubt doubts unknown unpredictable
volatile fluctuate fluctuations depend depends depending tentative risk risks speculation speculative rumor rumors""".split())

WORD = re.compile(r"[a-z][a-z0-9'\-]*")


def tokens(title: str) -> list[str]:
    return WORD.findall(title.lower().replace("’", "'"))


def stem(w: str) -> str:
    for suf in ("ings", "ing", "ers", "er", "ies", "es", "ed", "s"):
        if len(w) > len(suf) + 3 and w.endswith(suf):
            return w[: -len(suf)]
    return w


def sig(title: str) -> frozenset:
    return frozenset(stem(w) for w in tokens(title) if w not in STOP and len(w) > 2)


def tone(title: str) -> dict:
    ws = tokens(title)
    n = sum(1 for w in ws if w in NEG)
    p = sum(1 for w in ws if w in POS)
    u = sum(1 for w in ws if w in UNC)
    return {"neg": n, "pos": p, "unc": u, "score": 0 if n + p == 0 else round((p - n) / (p + n), 2)}


def topics(title: str) -> list[str]:
    return [k for k, rx in TOPIC_RE.items() if rx.search(title)]


ALIASES = {"wsj": "Wall Street Journal", "the wall street journal": "Wall Street Journal", "ap": "Associated Press",
           "ap news": "Associated Press", "the associated press": "Associated Press", "bloomberg.com": "Bloomberg",
           "reuters.com": "Reuters", "cnbc.com": "CNBC", "the new york times": "New York Times", "nytimes.com": "New York Times",
           "yahoo finance": "Yahoo Finance", "finance.yahoo.com": "Yahoo Finance", "marketwatch.com": "MarketWatch",
           "barron's": "Barron's", "the guardian": "The Guardian", "ft.com": "Financial Times", "financial times": "Financial Times",
           "fox business": "Fox Business", "foxbusiness.com": "Fox Business", "investopedia": "Investopedia"}


def outlet_name(raw: str | None) -> str:
    """Tidy an outlet name from a feed: 'ABC News - Breaking News...' -> 'ABC News', 'X | OilPrice.com' -> 'OilPrice.com'."""
    if not raw:
        return "Unknown"
    parts = [p.strip() for p in re.split(r"\s+[-|–—]\s+", raw) if p.strip()]
    pick = next((p for p in parts if re.search(r"\.(com|net|org|co|io|news)\b", p, re.I)), parts[0] if parts else raw)
    if ": " in pick and len(pick.split(": ")[0]) >= 3:  # 'Euronext Markets: Real-time Stock Market Data' -> 'Euronext Markets'
        pick = pick.split(": ")[0]
    return ALIASES.get(pick.lower(), pick)[:60]


def cluster(items: list[dict], now: dt.datetime, hours: float = 48) -> list[dict]:
    """Group headlines about the same story. Returns clusters ranked by outlet count and recency.

    Each story keeps the word set of its first headline; a later headline joins the story only if it
    matches that first headline (not just any member), which prevents loosely related stories from
    chaining together.
    """
    cutoff = now - dt.timedelta(hours=hours)
    fresh = []
    seen = set()
    for it in items:
        t = dt.datetime.fromisoformat(it["time"].replace("Z", "+00:00")) if it.get("time") else None
        if t is None or t < cutoff or t > now + dt.timedelta(hours=1):
            continue
        key = (it["outlet"], it["title"].lower())
        if key in seen:
            continue
        seen.add(key)
        fresh.append({**it, "_t": t, "_sig": sig(it["title"])})
    fresh.sort(key=lambda m: m["_t"])
    n = len(fresh)
    df = Counter(w for it in fresh for w in it["_sig"])
    rare_cut = max(3, int(0.015 * n))
    stories: list[dict] = []
    index = defaultdict(list)
    for it in fresh:
        sa = it["_sig"]
        best, best_sim = None, 0.0
        if len(sa) >= 3:
            cands = {cid for w in sa if df[w] <= rare_cut for cid in index[w]}
            for cid in cands:
                lead = stories[cid]["sig"]
                common = sa & lead
                if len(common) < 3 or not any(df[w] <= rare_cut for w in common):
                    continue
                overlap = len(common) / min(len(sa), len(lead))
                jac = len(common) / len(sa | lead)
                if overlap >= 0.6 and jac >= 0.25 and jac > best_sim:
                    best, best_sim = cid, jac
        if best is None:
            stories.append({"sig": sa, "members": [it]})
            for w in sa:
                if df[w] <= rare_cut:
                    index[w].append(len(stories) - 1)
        else:
            stories[best]["members"].append(it)
    out = []
    rank_kind = {"official": 0, "press": 1, "general": 2, "specialist": 3, "international": 4, "aggregator": 5}
    for st in stories:
        members = st["members"]
        outlets = sorted({m["outlet"] for m in members})
        members.sort(key=lambda m: (rank_kind.get(m["kind"], 9), m["_t"]))
        lead = members[0]
        last = max(m["_t"] for m in members)
        first = min(m["_t"] for m in members)
        age_h = (now - last).total_seconds() / 3600
        tones = [tone(m["title"]) for m in members]
        tp = Counter(t for m in members for t in topics(m["title"]))
        need = max(1, 0.3 * len(members))
        tp = Counter({t: c for t, c in tp.items() if c >= need})
        cid = hashlib.sha1(lead["title"].lower().encode()).hexdigest()[:10]
        out.append({
            "id": cid, "title": lead["title"], "link": lead["link"], "outlet": lead["outlet"], "outlets": outlets,
            "n_outlets": len(outlets), "n_items": len(members), "first": first.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "last": last.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "topics": [t for t, _ in tp.most_common(3)],
            "tone": round(sum(t["score"] for t in tones) / len(tones), 2),
            "neg": sum(t["neg"] > t["pos"] for t in tones), "pos": sum(t["pos"] > t["neg"] for t in tones),
            "score": round(len(outlets) * (0.5 ** (age_h / 12)) + 0.1 * len(members), 3),
            "items": [{"outlet": m["outlet"], "title": m["title"], "link": m["link"], "time": m["_t"].strftime("%Y-%m-%dT%H:%M:%SZ")}
                      for m in members[:12]],
        })
    out.sort(key=lambda c: (-c["score"], c["title"]))
    return out


def tone_index(items: list[dict], now: dt.datetime, hours: float = 24) -> dict:
    """Share of headlines that lean negative minus share that lean positive, over a window."""
    cutoff = now - dt.timedelta(hours=hours)
    n = neg = pos = 0
    for it in items:
        if not it.get("time"):
            continue
        t = dt.datetime.fromisoformat(it["time"].replace("Z", "+00:00"))
        if t < cutoff or t > now:
            continue
        s = tone(it["title"])
        n += 1
        neg += s["neg"] > s["pos"]
        pos += s["pos"] > s["neg"]
    return {"headlines": n, "neg_share": round(100 * neg / n, 1) if n else None,
            "pos_share": round(100 * pos / n, 1) if n else None,
            "net": round(100 * (pos - neg) / n, 1) if n else None}
