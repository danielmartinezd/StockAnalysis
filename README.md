# StockAnalysis

Enter a US-listed stock, pick one valuation method or all of them, and get a plain verdict from each: green for a good opportunity, red for not worth it, with a short paragraph saying why. Each verdict opens a full report with the tests, the working and ten years of figures.

Live site: https://danielmartinezd.github.io/StockAnalysis/

## Methods

| Method | What it asks | Green when |
| --- | --- | --- |
| Buffett owner earnings | Is a quality business priced well below the value of its future cash? | It passes the quality tests and the price is under intrinsic value less your margin of safety |
| Graham defensive investor | Does it meet the seven tests from *The Intelligent Investor*? | Price is under the Graham number and at most one other test fails |
| Lynch PEG ratio | Is the P/E justified by earnings growth? | PEG is 1 or less |
| Greenblatt magic formula | Is it both cheap (earnings yield) and good (return on capital)? | Combined rank is in the top 10% of ranked companies |
| Piotroski F-score | Are the finances getting stronger? | 7 or more of the 9 signals pass |

The formulas live in `js/core.js`, one function per method. To add a method, write a function that returns `{state, stamp, summary, kpis, checks, work, notes}` and add it to `SA.methods`; the overview and the report page pick it up.

## Where the data comes from

| Data | Source | Refreshed by |
| --- | --- | --- |
| Share prices, market value, sector | Nasdaq stock screener | GitHub Action, every weekday |
| 10-year Treasury yield | US Treasury daily yield curve | GitHub Action, every weekday |
| Greenblatt ranks | Worked out from the two above and the filings | GitHub Action, every weekday |
| Annual figures (income, balance sheet, cash flow) | SEC EDGAR XBRL company facts | **You, from your own computer** |

A web page cannot fetch these sources directly (the browser blocks it), so a script builds small JSON files under `data/` and the page reads those.

The SEC refuses requests from GitHub's servers, so the workflow tries the filings step, skips it when it fails, and keeps the figures already in `data/f`. Annual figures only change when a company files a new annual report, so refreshing them every few weeks is enough.

## Refresh the filings on your computer

Needs Python 3.9 or later, `curl` and `git`. The SEC asks every caller to identify themselves with a name and email.

```bash
git clone https://github.com/danielmartinezd/StockAnalysis.git
cd StockAnalysis

# macOS / Linux
export SEC_USER_AGENT="Your Name you@example.com"
# Windows PowerShell
# $env:SEC_USER_AGENT = "Your Name you@example.com"

# Every company (downloads about 1.3 GB from the SEC, takes several minutes)
python3 scripts/build_data.py

# Or only a few companies (seconds)
python3 scripts/build_data.py --tickers KO,AAPL,MSFT

git add data
git commit -m "Refresh filings"
git push
```

Other options: `--stage market` rebuilds only prices and ranks, `--stage fundamentals` only the filings, `--facts-zip PATH` reuses a `companyfacts.zip` you already downloaded.

## Live mode on your computer

```bash
export SEC_USER_AGENT="Your Name you@example.com"
python3 scripts/serve.py
```

Then open http://localhost:8000. In live mode every click on Analyse fetches that company's filings from the SEC and the latest Nasdaq quote at that moment, so nothing is stale and no data needs to be built first. Greenblatt ranks still come from `data/magic.json`, because a rank needs every company at once.

`python3 -m http.server 8000` also serves the site, but from the stored files only. Opening `index.html` straight from disk does not work, because the page loads its data over HTTP.

## Limits

- US filers reporting under US GAAP only. Foreign companies filing under IFRS are not covered.
- Figures are from the latest full fiscal year, not the last twelve months.
- Older per-share figures are restated for stock splits detected from jumps in the share count. Check the report's history table if a result looks odd.
- Banks, insurers and other financial companies do not fit most of these measures; the page says so when it sees one.
- This is a calculator, not investment advice.
