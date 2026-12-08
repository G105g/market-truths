"""Everything the engine tracks: series, tickers, feeds, schedules. Edit here, not in code."""
from __future__ import annotations

from dataclasses import dataclass

PAGES_URL = "https://g105g.github.io/market-truths/"
REPO_URL = "https://github.com/G105g/market-truths"


@dataclass(frozen=True)
class Series:
    id: str
    name: str
    page: str                 # fed, rates, inflation, jobs, growth, credit, banks, energy, valuation, fiscal
    kind: str                 # rate | spread | level | index | change
    unit: str = "%"
    dp: int = 2
    lo: float = -1e18         # plausible range of the raw value (validation)
    hi: float = 1e18
    scale: float = 1.0        # display = raw * scale
    long: bool = False        # fetch full history (for long percentiles)
    note: str = ""
    max_age: int | None = None  # days before the latest reading counts as late (default by frequency)


S = Series
FRED: list[Series] = [
    # Fed policy and liquidity
    S("DFEDTARU", "Fed funds target, upper bound", "fed", "rate", lo=0, hi=25),
    S("DFEDTARL", "Fed funds target, lower bound", "fed", "rate", lo=0, hi=25),
    S("EFFR", "Effective fed funds rate", "fed", "rate", lo=0, hi=25),
    S("IORB", "Interest on reserve balances", "fed", "rate", lo=0, hi=25),
    S("SOFR", "SOFR overnight rate", "fed", "rate", lo=0, hi=25),
    S("WALCL", "Fed balance sheet", "fed", "level", "$T", 2, 1e5, 3e7, 1e-6),
    S("WRESBAL", "Bank reserves at the Fed", "fed", "level", "$T", 2, 1e4, 2e7, 1e-6),
    S("RRPONTSYD", "Overnight reverse repo", "fed", "level", "$B", 0, 0, 3000),
    S("M2SL", "M2 money supply", "fed", "index", "%", 1, 1000, 1e6),
    # Treasury rates
    S("DGS3MO", "3-month Treasury yield", "rates", "rate", lo=0, hi=25),
    S("DGS2", "2-year Treasury yield", "rates", "rate", lo=0, hi=25),
    S("DGS5", "5-year Treasury yield", "rates", "rate", lo=0, hi=25),
    S("DGS10", "10-year Treasury yield", "rates", "rate", lo=0, hi=25),
    S("DGS30", "30-year Treasury yield", "rates", "rate", lo=0, hi=25),
    S("T10Y2Y", "10-year minus 2-year spread", "rates", "spread", "pt", 2, -6, 6),
    S("T10Y3M", "10-year minus 3-month spread", "rates", "spread", "pt", 2, -6, 6),
    S("DFII10", "10-year real yield (TIPS)", "rates", "rate", lo=-4, hi=8),
    S("THREEFYTP10", "10-year term premium (Kim-Wright)", "rates", "rate", lo=-4, hi=8, max_age=21),
    S("MORTGAGE30US", "30-year mortgage rate", "rates", "rate", lo=1, hi=25),
    # Inflation
    S("CPIAUCSL", "CPI, all items", "inflation", "index", "%", 1, 50, 2000),
    S("CPILFESL", "Core CPI (excluding food and energy)", "inflation", "index", "%", 1, 50, 2000),
    S("PCEPI", "PCE price index", "inflation", "index", "%", 1, 20, 1000),
    S("PCEPILFE", "Core PCE price index", "inflation", "index", "%", 1, 20, 1000),
    S("STICKCPIM159SFRBATL", "Sticky-price CPI (Atlanta Fed)", "inflation", "rate", "%", 1, -10, 30),
    S("CORESTICKM159SFRBATL", "Core sticky-price CPI (Atlanta Fed)", "inflation", "rate", "%", 1, -10, 30),
    S("MEDCPIM094SFRBCLE", "Median CPI (Cleveland Fed)", "inflation", "index", "%", 1, 50, 2000),
    S("TRMMEANCPIM094SFRBCLE", "Trimmed-mean CPI (Cleveland Fed)", "inflation", "index", "%", 1, 50, 2000),
    S("PCETRIM12M159SFRBDAL", "Trimmed-mean PCE (Dallas Fed)", "inflation", "rate", "%", 1, -10, 30),
    S("T5YIE", "5-year breakeven inflation", "inflation", "rate", lo=-3, hi=8),
    S("T10YIE", "10-year breakeven inflation", "inflation", "rate", lo=-3, hi=8),
    S("T5YIFR", "5-year, 5-year forward inflation", "inflation", "rate", lo=-3, hi=8),
    S("EXPINF1YR", "1-year expected inflation (Cleveland Fed)", "inflation", "rate", lo=-5, hi=20),
    S("MICH", "1-year inflation expectations (UMich)", "inflation", "rate", "%", 1, -5, 20),
    # Jobs
    S("PAYEMS", "Nonfarm payrolls", "jobs", "change", "k", 0, 50000, 300000),
    S("UNRATE", "Unemployment rate", "jobs", "rate", "%", 1, 0, 30),
    S("U6RATE", "U-6 underemployment rate", "jobs", "rate", "%", 1, 0, 40),
    S("CIVPART", "Labor force participation", "jobs", "rate", "%", 1, 40, 80),
    S("LNS12300060", "Prime-age employment rate (25-54)", "jobs", "rate", "%", 1, 50, 95),
    S("ICSA", "Initial jobless claims", "jobs", "level", "k", 0, 5e4, 8e6, 1e-3),
    S("CCSA", "Continuing jobless claims", "jobs", "level", "M", 2, 3e5, 3e7, 1e-6, max_age=20),  # runs a week behind initial claims
    S("JTSJOL", "Job openings (JOLTS)", "jobs", "level", "M", 2, 1000, 25000, 1e-3),
    S("CES0500000003", "Average hourly earnings", "jobs", "index", "%", 1, 10, 200),
    S("SAHMREALTIME", "Sahm rule recession indicator", "jobs", "spread", "pt", 2, -2, 15),
    # Growth
    S("A191RL1Q225SBEA", "Real GDP growth, annualized", "growth", "rate", "%", 1, -40, 40),
    S("GDPNOW", "GDPNow estimate (Atlanta Fed)", "growth", "rate", "%", 1, -40, 40),
    S("INDPRO", "Industrial production", "growth", "index", "%", 1, 10, 500),
    S("RSAFS", "Retail sales", "growth", "index", "%", 1, 1e4, 5e6),
    S("UMCSENT", "Consumer sentiment (UMich)", "growth", "level", "", 1, 20, 130),
    S("GDP", "Nominal GDP", "growth", "level", "$T", 1, 1000, 2e5, 1e-3, long=True),
    # Credit
    S("BAMLH0A0HYM2", "High-yield bond spread", "credit", "spread", "pt", 2, 1, 30),
    S("BAMLC0A0CM", "Investment-grade bond spread", "credit", "spread", "pt", 2, 0.2, 8),
    S("BAMLH0A3HYC", "CCC-and-lower bond spread", "credit", "spread", "pt", 2, 2, 60),
    S("DRCCLACBS", "Credit card delinquency rate (banks)", "credit", "rate", lo=0, hi=20),
    S("DRSFRMACBS", "Mortgage delinquency rate (banks)", "credit", "rate", lo=0, hi=20),
    S("DRCRELEXFACBS", "Commercial real estate delinquency (banks)", "credit", "rate", lo=0, hi=20),
    S("DRBLACBS", "Business loan delinquency (banks)", "credit", "rate", lo=0, hi=20),
    S("DRTSCILM", "Banks tightening business-loan standards (net %)", "credit", "rate", "%", 1, -60, 100),
    S("TDSP", "Household debt service ratio", "credit", "rate", lo=3, hi=20, max_age=300),
    S("STLFSI4", "St. Louis Fed financial stress index", "credit", "level", "", 2, -6, 20),
    S("NFCI", "Chicago Fed financial conditions index", "credit", "level", "", 2, -3, 10),
    S("DPSACBW027SBOG", "Bank deposits", "banks", "index", "%", 1, 1000, 1e5),
    # Energy, dollar, valuation, fiscal
    S("DCOILBRENTEU", "Brent crude (EIA spot)", "energy", "level", "$", 2, 5, 300),
    S("DTWEXBGS", "Broad dollar index (Fed)", "energy", "level", "", 1, 50, 250, max_age=14),
    S("NCBEILQ027S", "Market value of corporate equities", "valuation", "level", "$T", 1, 1e5, 1e9, 1e-6, long=True, max_age=290),
    S("GFDEGDQ188S", "Federal debt, share of GDP", "fiscal", "rate", "%", 1, 20, 250, max_age=290),
    S("A091RC1Q027SBEA", "Federal interest payments, annualized", "fiscal", "index", "%", 1, 1, 1e5),
]
FRED_BY_ID = {s.id: s for s in FRED}

# Yahoo Finance symbols: (symbol, display name, group)
MARKETS: list[tuple[str, str, str]] = [
    ("^GSPC", "S&P 500", "index"), ("^IXIC", "Nasdaq Composite", "index"), ("^DJI", "Dow Jones Industrials", "index"),
    ("^RUT", "Russell 2000", "index"), ("^SOX", "Chip index (SOX)", "index"), ("^VIX", "VIX", "vol"),
    ("^IRX", "13-week bill yield", "rate"), ("^FVX", "5-year yield", "rate"), ("^TNX", "10-year yield", "rate"), ("^TYX", "30-year yield", "rate"),
    ("^KS11", "KOSPI", "global"), ("^N225", "Nikkei 225", "global"), ("^HSI", "Hang Seng", "global"),
    ("^STOXX50E", "Euro Stoxx 50", "global"), ("^FTSE", "FTSE 100", "global"),
    ("XLK", "Technology", "sector"), ("XLF", "Financials", "sector"), ("XLE", "Energy", "sector"), ("XLV", "Health care", "sector"),
    ("XLI", "Industrials", "sector"), ("XLY", "Consumer discretionary", "sector"), ("XLP", "Consumer staples", "sector"),
    ("XLU", "Utilities", "sector"), ("XLB", "Materials", "sector"), ("XLRE", "Real estate", "sector"), ("XLC", "Communication", "sector"),
    ("SMH", "Semiconductor ETF", "sector"), ("IWM", "Small caps (IWM)", "sector"),
    ("HYG", "High-yield bonds (HYG)", "credit"), ("JNK", "High-yield bonds (JNK)", "credit"), ("LQD", "Investment-grade bonds (LQD)", "credit"),
    ("BKLN", "Leveraged loans (BKLN)", "credit"), ("BIZD", "BDC fund (BIZD)", "credit"), ("TLT", "Long Treasuries (TLT)", "credit"),
    ("KRE", "Regional banks (KRE)", "banks"), ("KBE", "Bank stocks (KBE)", "banks"),
    ("ARCC", "Ares Capital", "privcredit"), ("OBDC", "Blue Owl Capital Corp", "privcredit"), ("BXSL", "Blackstone Secured Lending", "privcredit"),
    ("FSK", "FS KKR Capital", "privcredit"), ("APO", "Apollo", "privcredit"), ("ARES", "Ares Management", "privcredit"),
    ("BX", "Blackstone", "privcredit"), ("KKR", "KKR", "privcredit"), ("OWL", "Blue Owl", "privcredit"),
    ("NVDA", "Nvidia", "ai"), ("MSFT", "Microsoft", "ai"), ("GOOGL", "Alphabet", "ai"), ("AMZN", "Amazon", "ai"), ("META", "Meta", "ai"),
    ("ORCL", "Oracle", "ai"), ("AVGO", "Broadcom", "ai"), ("AMD", "AMD", "ai"), ("TSM", "TSMC", "ai"), ("ASML", "ASML", "ai"),
    ("ARM", "Arm", "ai"), ("SMCI", "Super Micro", "ai"), ("CRWV", "CoreWeave", "ai"), ("NBIS", "Nebius", "ai"), ("PLTR", "Palantir", "ai"),
    ("VRT", "Vertiv", "ai"), ("CEG", "Constellation Energy", "ai"), ("ANT", "Anthropic", "ai"), ("SPCX", "SpaceX", "ai"),
    ("9984.T", "SoftBank Group", "ai"),
    ("MU", "Micron", "memory"), ("SNDK", "SanDisk", "memory"), ("WDC", "Western Digital", "memory"), ("STX", "Seagate", "memory"),
    ("000660.KS", "SK Hynix", "memory"), ("005930.KS", "Samsung Electronics", "memory"), ("285A.T", "Kioxia", "memory"),
    ("BZ=F", "Brent crude", "macro"), ("CL=F", "WTI crude", "macro"), ("NG=F", "Natural gas", "macro"), ("GC=F", "Gold", "macro"),
    ("SI=F", "Silver", "macro"), ("HG=F", "Copper", "macro"), ("DX-Y.NYB", "US dollar index", "macro"),
    ("EURUSD=X", "Euro in dollars", "macro"), ("JPY=X", "Dollar in yen", "macro"), ("BTC-USD", "Bitcoin", "macro"), ("ETH-USD", "Ether", "macro"),
]
MARKET_NAME = {s: n for s, n, _ in MARKETS}

# Equal-weight baskets used by the scoreboard and charts (names with three years of history)
AI_BASKET = ["NVDA", "MSFT", "GOOGL", "AMZN", "META", "ORCL", "AVGO", "AMD", "TSM", "ASML"]
AI_WIDE = ["NVDA", "MSFT", "GOOGL", "AMZN", "META", "ORCL", "AVGO", "AMD", "TSM", "ASML", "ARM", "SMCI", "CRWV",
           "NBIS", "PLTR", "VRT", "CEG", "ANT", "SPCX", "9984.T"]
MEMORY = ["MU", "SNDK", "WDC", "STX", "000660.KS", "005930.KS", "285A.T"]
PRIVATE_CREDIT = ["ARCC", "OBDC", "BXSL", "FSK", "APO", "ARES", "BX", "KKR", "OWL", "BIZD"]

# News feeds: (key, outlet, url, kind). Headlines and links only are stored.
FEEDS: list[tuple[str, str, str, str]] = [
    ("fed_press", "Federal Reserve", "https://www.federalreserve.gov/feeds/press_all.xml", "official"),
    ("fed_speech", "Federal Reserve speeches", "https://www.federalreserve.gov/feeds/speeches.xml", "official"),
    ("bea", "BEA", "https://apps.bea.gov/rss/rss.xml", "official"),
    ("sec_press", "SEC", "https://www.sec.gov/news/pressreleases.rss", "official"),
    ("cnbc_top", "CNBC", "https://www.cnbc.com/id/100003114/device/rss/rss.html", "press"),
    ("cnbc_econ", "CNBC", "https://www.cnbc.com/id/20910258/device/rss/rss.html", "press"),
    ("cnbc_fin", "CNBC", "https://www.cnbc.com/id/10000664/device/rss/rss.html", "press"),
    ("mw_top", "MarketWatch", "https://feeds.content.dowjones.io/public/rss/mw_topstories", "press"),
    ("mw_pulse", "MarketWatch", "https://feeds.content.dowjones.io/public/rss/mw_marketpulse", "press"),
    ("wsj_markets", "Wall Street Journal", "https://feeds.content.dowjones.io/public/rss/RSSMarketsMain", "press"),
    ("bbg_markets", "Bloomberg", "https://feeds.bloomberg.com/markets/news.rss", "press"),
    ("bbg_econ", "Bloomberg", "https://feeds.bloomberg.com/economics/news.rss", "press"),
    ("ft_markets", "Financial Times", "https://www.ft.com/markets?format=rss", "press"),
    ("investing", "Investing.com", "https://www.investing.com/rss/news.rss", "press"),
    ("seeking_alpha", "Seeking Alpha", "https://seekingalpha.com/market_currents.xml", "press"),
    ("bi_markets", "Business Insider", "https://markets.businessinsider.com/rss/news", "press"),
    ("fortune", "Fortune", "https://fortune.com/feed/fortune-feeds/?id=3230629", "press"),
    ("nyt_business", "New York Times", "https://rss.nytimes.com/services/xml/rss/nyt/Business.xml", "general"),
    ("nyt_economy", "New York Times", "https://rss.nytimes.com/services/xml/rss/nyt/Economy.xml", "general"),
    ("guardian", "The Guardian", "https://www.theguardian.com/business/rss", "general"),
    ("bbc", "BBC", "https://feeds.bbci.co.uk/news/business/rss.xml", "general"),
    ("npr", "NPR", "https://feeds.npr.org/1017/rss.xml", "general"),
    ("economist", "The Economist", "https://www.economist.com/finance-and-economics/rss.xml", "general"),
    ("axios", "Axios", "https://api.axios.com/feed/", "general"),
    ("banking_dive", "Banking Dive", "https://www.bankingdive.com/feeds/news/", "specialist"),
    ("oilprice", "OilPrice.com", "https://oilprice.com/rss/main", "specialist"),
    ("fxstreet", "FXStreet", "https://www.fxstreet.com/rss/news", "specialist"),
    ("register", "The Register", "https://www.theregister.com/headlines.atom", "specialist"),
    ("tomshw", "Tom's Hardware", "https://www.tomshardware.com/feeds/all", "specialist"),
    ("techcrunch", "TechCrunch", "https://techcrunch.com/feed/", "specialist"),
    ("scmp", "South China Morning Post", "https://www.scmp.com/rss/92/feed", "international"),
    ("japantimes", "Japan Times", "https://www.japantimes.co.jp/business/feed/", "international"),
    ("aljazeera", "Al Jazeera", "https://www.aljazeera.com/xml/rss/all.xml", "international"),
]
_GN = "https://news.google.com/rss/search?hl=en-US&gl=US&ceid=US:en&q="
GOOGLE_NEWS = [
    ("gn_fed", _GN + "%22Federal+Reserve%22+OR+FOMC+when:2d"),
    ("gn_inflation", _GN + "inflation+OR+CPI+OR+PCE+when:2d"),
    ("gn_jobs", _GN + "payrolls+OR+%22jobless+claims%22+OR+unemployment+when:2d"),
    ("gn_markets", _GN + "%22stock+market%22+OR+%22Wall+Street%22+when:1d"),
    ("gn_credit", _GN + "%22private+credit%22+OR+%22bank+failure%22+OR+%22high-yield%22+when:3d"),
    ("gn_ai", _GN + "Nvidia+OR+OpenAI+OR+CoreWeave+OR+%22AI+bubble%22+when:2d"),
    ("gn_memory", _GN + "DRAM+OR+NAND+OR+%22memory+chip%22+OR+Micron+OR+%22SK+Hynix%22+when:3d"),
    ("gn_energy", _GN + "oil+prices+OR+Brent+OR+Hormuz+when:2d"),
]

# BLS release dates, read from bls.gov/schedule/news_release/*.htm on 2026-12-07 (BLS refuses automated clients).
BLS_SCHEDULE = {
    "CPI": ("Consumer Price Index", "08:30", [
        ("2026-11-10", "Oct 2026"), ("2026-12-10", "Nov 2026"), ("2027-01-13", "Dec 2026"), ("2027-02-11", "Jan 2027"),
        ("2027-03-10", "Feb 2027"), ("2027-04-13", "Mar 2027"), ("2027-05-12", "Apr 2027"), ("2027-06-10", "May 2027"),
        ("2027-07-14", "Jun 2027"), ("2027-08-11", "Jul 2027"), ("2027-09-14", "Aug 2027"), ("2027-10-14", "Sep 2027"),
        ("2027-11-10", "Oct 2027"), ("2027-12-10", "Nov 2027")]),
    "JOBS": ("Employment Situation (jobs report)", "08:30", [
        ("2026-11-06", "Oct 2026"), ("2026-12-04", "Nov 2026"), ("2027-01-08", "Dec 2026"), ("2027-02-05", "Jan 2027"),
        ("2027-03-05", "Feb 2027"), ("2027-04-02", "Mar 2027"), ("2027-05-07", "Apr 2027"), ("2027-06-04", "May 2027"),
        ("2027-07-02", "Jun 2027"), ("2027-08-06", "Jul 2027"), ("2027-09-03", "Aug 2027"), ("2027-10-08", "Sep 2027"),
        ("2027-11-05", "Oct 2027"), ("2027-12-03", "Nov 2027")]),
    "JOLTS": ("Job openings (JOLTS)", "10:00", [
        ("2026-12-01", "Oct 2026"), ("2027-01-05", "Nov 2026"), ("2027-02-02", "Dec 2026"), ("2027-03-09", "Jan 2027"),
        ("2027-03-30", "Feb 2027"), ("2027-05-04", "Mar 2027"), ("2027-06-02", "Apr 2027"), ("2027-06-29", "May 2027"),
        ("2027-08-03", "Jun 2027"), ("2027-08-31", "Jul 2027"), ("2027-10-05", "Aug 2027"), ("2027-11-02", "Sep 2027"),
        ("2027-12-01", "Oct 2027")]),
    "PPI": ("Producer Price Index", "08:30", [
        ("2026-11-13", "Oct 2026"), ("2026-12-15", "Nov 2026"), ("2027-01-14", "Dec 2026"), ("2027-02-12", "Jan 2027"),
        ("2027-03-12", "Feb 2027"), ("2027-04-14", "Mar 2027"), ("2027-05-13", "Apr 2027"), ("2027-06-11", "May 2027"),
        ("2027-07-15", "Jun 2027"), ("2027-08-10", "Jul 2027"), ("2027-09-10", "Aug 2027"), ("2027-10-15", "Sep 2027"),
        ("2027-11-12", "Oct 2027"), ("2027-12-15", "Nov 2027")]),
}
BLS_SCHEDULE_CHECKED = "2026-12-07"

# Company and market events that no keyless feed publishes. Review weekly; each carries its source.
MANUAL_EVENTS = [
    {"date": "2026-12-08", "time": None, "title": "SpaceX 180-day IPO lockup ends", "kind": "supply",
     "source": "TIKR", "url": "https://www.tikr.com/blog/will-798-million-unlocked-spacex-shares-on-december-8-swamp-starships-catch"},
    {"date": "2026-12-09", "time": "16:05", "title": "Broadcom fiscal Q4 results (after the close)", "kind": "earnings",
     "source": "Broadcom", "url": "https://investors.broadcom.com/"},
    {"date": "2026-12-09", "time": None, "title": "Nvidia 10-Q due (end of five-day extension)", "kind": "filing",
     "source": "SEC NT 10-Q", "url": "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0001045810&type=10-Q"},
    {"date": "2026-12-17", "time": "16:05", "title": "Micron fiscal Q1 results (after the close)", "kind": "earnings",
     "source": "Micron", "url": "https://investors.micron.com/"},
]
MANUAL_EVENTS_CHECKED = "2026-12-07"

# SEC filings watch (runs only when a contact string is configured, as SEC fair-access rules ask)
SEC_WATCH = ["NVDA", "MSFT", "GOOGL", "AMZN", "META", "ORCL", "AVGO", "AMD", "MU", "WDC", "STX", "SNDK", "CRWV",
             "SMCI", "PLTR", "VRT", "CEG", "NBIS", "ARCC", "OBDC", "BXSL", "FSK", "APO", "ARES", "BX", "KKR", "OWL", "ANT", "SPCX"]
SEC_8K_ITEMS = {
    "1.03": "Bankruptcy or receivership",
    "2.04": "Triggering event that accelerates an obligation",
    "2.06": "Material impairment",
    "3.01": "Delisting notice or failure to meet listing rule",
    "4.01": "Change of auditor",
    "4.02": "Prior financial statements should no longer be relied on",
    "5.02": "Departure or appointment of directors or officers",
}
