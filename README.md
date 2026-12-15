# Market Truths

The market's headwinds in one place, from public data, scored by fixed rules. **No AI writes anything in the app or its reports.**
Not investment advice.

- **Phone app:** <https://g105g.github.io/market-truths/>. Open it, then choose *Add to Home Screen*. It refreshes in the cloud about every 5 minutes during the US market day (GitHub's shortest schedule) and hourly at other times.
- **Windows program:** download the installer or the portable ZIP from [Releases](https://github.com/G105g/market-truths/releases/latest). While open it fetches its own data: new prices and yields every minute while US markets are open (adjustable in Settings), less often around the session and at night.

## What it covers

| Page | What is on it |
|---|---|
| Overview | Headwinds scoreboard (ten pillars, 0 to 100), key figures, odds card, what changed in 24 hours |
| Economy | Fed and rates, inflation, jobs and growth, credit and banks |
| Markets | Odds and month radar, AI ecosystem, memory and chips, sentiment, 100-year lens |
| News | About 40 feeds grouped into stories, ranked by how many outlets ran them, with headline tone |
| Calendar | FOMC meetings, CPI, PCE, jobs and other releases, earnings and filing deadlines |
| Weekly reports | A Saturday "Week in Review" web page and PDF |
| Sources | Every source, whether it answered on the last run, and the cross-checks |

## Where the numbers come from

FRED (St. Louis Fed, which republishes BLS, BEA, Federal Reserve and Treasury data), the Federal Reserve, the New York Fed,
the U.S. Treasury, the FDIC, the CFTC, Cboe, the BEA release calendar, Yahoo Finance prices and about 40 news feeds.
Every number shows its source and date. A source that fails keeps its last good copy, marked late; nothing is invented.

## How it works

- `engine/` is a Python standard-library program: fetch, validate, calculate, write `site/data/*.json`.
- `site/` is the app (plain HTML, CSS and JavaScript, no outside scripts). The phone app and the Windows program show the same pages.
- `.github/workflows/refresh.yml` rebuilds the data and republishes the site every 5 minutes in market hours and hourly otherwise (`engine/pace.py` mirrors its schedule); `weekly.yml` writes the Week in Review on Saturdays.
- `app/main.py` is the Windows program: a native window (WebView2) around a private local web server.
- *Odds from history* compares today with every month-end since 1955 on seven fixed measures and counts what the S&P 500 did next.
  It is a count of past cases, not a forecast.

## Build it yourself

```
python -m unittest discover -s tests -t .
python -m engine.build --out site/data --cache cache
python -m engine.weekly --data site/data --cache cache --out reports
```

The cloud copy (GitHub Actions) reads FRED through FRED's API, because FRED's download page does not answer
GitHub's servers. It needs a free FRED API key (https://fredaccount.stlouisfed.org/apikeys) saved as the repository
secret `FRED_API_KEY`. The Windows program uses the download page and needs no key. The optional secret
`SEC_CONTACT` (a contact line sent only to sec.gov) turns on the SEC filings check.

Windows program (needs Python 3.12, `pip install -r requirements-app.txt` and Inno Setup 6):

```
powershell -ExecutionPolicy Bypass -File scripts\build_windows.ps1
```

## Privacy

No accounts, cookies, tracking or ads. The program and the phone app only read public data sources, with a plain program name.
The optional SEC filings watch sends a contact string only to sec.gov, because EDGAR asks automated readers for one.

## Disclosure

The code was written with the help of Claude, an AI model made by Anthropic. Anthropic (ANT) is tracked by the same rules as every
other company here. The app and reports contain no AI-written text: every sentence is a fixed template filled in with numbers.
