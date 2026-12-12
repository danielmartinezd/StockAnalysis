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
| Garcia 10-year return | If earnings keep growing and the P/E returns to its ten-year average, what does the share return a year? | Projected return is 15% a year or more |

The formulas live in `js/core.js`, one function per method. To add a method, write a function that returns `{state, stamp, summary, kpis, checks, work, notes}` and add it to `SA.methods`; the overview and the report page pick it up.

## Where the data comes from

| Data | Source | When |
| --- | --- | --- |
| Company figures (income, balance sheet, cash flow) | [Quotelinks SEC Fundamentals API](https://www.quotelinks.com/api/sec-fundamentals/), rebuilt nightly from SEC EDGAR | Fetched in your browser each time you click Analyse |
| Share prices and market value | Nasdaq stock list for market value, Nasdaq quote service for the latest close | GitHub Action, every weekday evening |
| 10-year Treasury yield | US Treasury daily yield curve | GitHub Action, every weekday evening |
| Ten years of month-end prices, 1,000 largest companies (for the Garcia average P/E) | Nasdaq price history | GitHub Action, every Saturday |
| Greenblatt ranks | Built from prices and SEC filings stored in `data/f` | Only after a local data build (see below) |

Clicking Analyse on the live site needs no setup: the figures come straight from the API (free, no key) and cover the last twelve months reported, up to the company's latest quarterly filing. The Quotelinks API is free for personal, non-commercial use and does not allow redistribution, so its data is never stored in this repo.

### What counts toward a verdict

Verdicts rest on current figures only: the latest twelve months and the balance sheet of the latest quarter. If a company's latest figures end before last year, no method gives a verdict. Tests that look back many years (Graham's ten years without a loss, five-year growth and the like) appear in each report under "Track record" as background and are not counted. Growth rates still feed the formulas that need one: Lynch's PEG and the default growth assumption in the Buffett valuation, which you can change.

## Optional: build data yourself from the SEC

The site falls back to files under `data/f` when the API cannot be reached, and the Greenblatt rank needs them (a rank compares every company at once). These come directly from SEC EDGAR, which refuses requests from GitHub's servers, so this step runs on your own computer. Needs Python 3.9 or later, `curl` and `git`. The SEC asks every caller to identify themselves with a name and email.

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

Other options: `--stage market` rebuilds only prices and ranks, `--stage fundamentals` only the filings, `--facts-zip PATH` reuses a `companyfacts.zip` you already downloaded. Files built this way hold full fiscal years, not the last twelve months.

## Live mode on your computer

```bash
export SEC_USER_AGENT="Your Name you@example.com"
python3 scripts/serve.py
```

Then open http://localhost:8000. Here every click on Analyse fetches that company's filings straight from the SEC and the latest Nasdaq quote at that moment, without any third-party API. Figures in this mode are full fiscal years. Greenblatt ranks still come from `data/magic.json`, because a rank needs every company at once.

`python3 -m http.server 8000` also serves the site, but from the stored files only. Opening `index.html` straight from disk does not work, because the page loads its data over HTTP.

## Limits

- US filers reporting in US dollars under US GAAP. Foreign companies filing under IFRS are not covered.
- The price is the last one stored by the weekday build, not an intraday quote. Type a price in the box to override it.
- Without a local data build, the Greenblatt verdict uses fixed marks (10% earnings yield, 25% return on capital) instead of a rank.
- Banks, insurers and other financial companies do not fit most of these measures; the page says so when it sees one.
- This is a calculator, not investment advice.
