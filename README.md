# StockAnalysis

Enter a US-listed stock, pick one valuation method or all of them, and get a plain verdict from each: green for a good opportunity, red for not worth it, yellow where the numbers look good but rest on something unlikely to last, with a short paragraph saying why. Each verdict opens a full report with the tests, the working and ten years of figures.

Live site: https://danielmartinezd.github.io/StockAnalysis/

## Run it on your computer

The site is plain HTML, CSS and JavaScript with no build step, so all you need is a way to serve the folder over HTTP. Opening `index.html` by double-clicking it does not work, because the pages load their data with web requests.

**1. Get the code** (once):

```bash
git clone https://github.com/danielmartinezd/StockAnalysis.git
cd StockAnalysis
```

**2. Start it.** Either of these works. You need Python 3.9 or later and nothing else to install.

```bash
# Simple: serves the files, your browser fetches the data itself (same as the live site)
python3 -m http.server 8000

# Live mode: also fetches filings straight from the SEC (see "Live mode" below)
export SEC_USER_AGENT="Your Name you@example.com"      # Windows PowerShell: $env:SEC_USER_AGENT = "Your Name you@example.com"
python3 scripts/serve.py
```

**3. Open** http://localhost:8000, pick a company from the dropdown or type a ticker, choose the methods and click Analyse. Stop the server with Ctrl+C.

Things to know when running locally:

- **Keys are per address.** Keys you pasted into "Data sources and keys" on the live site are saved in that site's browser storage, so on `localhost:8000` you paste them again (they stay in your browser only).
- **After you pull new code**, do a hard refresh (Ctrl+Shift+R, or Cmd+Shift+R on a Mac) so the browser does not keep old scripts.
- **If every company says the data service cannot be reached**, the free service may be blocking your network. Add a Financial Modeling Prep key in the panel, or use live mode.
- **Port in use?** Pick another, such as `python3 -m http.server 8080`, and open that address instead. Live mode takes the port from the first argument too: `python3 scripts/serve.py 8080`.
- **Edit and reload.** Changes to files under `js/`, `css/` or the HTML pages show after a hard refresh. Company descriptions live in `data/about.json`.

## Methods

| Method | What it asks | Green when |
| --- | --- | --- |
| Buffett owner earnings | Is a quality business priced well below the value of its future cash? | It passes the quality tests and the price is under intrinsic value less your margin of safety |
| Graham defensive investor | Does it meet the seven tests from *The Intelligent Investor*? | Price is under the Graham number and at most one other test fails |
| Lynch PEG ratio | Is the P/E justified by earnings growth? | PEG is 1 or less |
| Greenblatt magic formula | Is it both cheap (earnings yield) and good (return on capital)? | Combined rank is in the top 10% of ranked companies |
| Piotroski F-score | Are the finances getting stronger? | 7 or more of the 9 signals pass |
| Garcia owner's cash | What is the cash the business leaves its owners worth today, in a bad, base and good case? | Price is at or below the base-case value |

The formulas live in `js/core.js`, one function per method. To add a method, write a function that returns `{state, stamp, summary, kpis, checks, work, notes}` and add it to `SA.methods`; the overview and the report page pick it up.

## Where the data comes from

**Company figures** come from the first source that answers when you click Analyse:

| Order | Source | Needs | What you get |
| --- | --- | --- | --- |
| 1 | [Quotelinks SEC Fundamentals API](https://www.quotelinks.com/api/sec-fundamentals/), rebuilt nightly from SEC EDGAR | Nothing | Last twelve months, up to the latest quarterly filing |
| 2 | [Financial Modeling Prep](https://site.financialmodelingprep.com/) | A free key (250 calls a day; one analysis uses 4) | Full fiscal years, five years of history |
| 3 | The copy of SEC filings stored in `data/f` | A local data build (see below) | Full fiscal years, as old as the last build |

When the site falls back to source 2 it says "Backup figures". When it falls back to source 3 it shows a red "Not up to date" warning with the date the copy was built.

**Price** is live from [Finnhub](https://finnhub.io/) when a free key is saved (60 calls a minute). Without one, it is the last Nasdaq close, refreshed by a GitHub Action every weekday evening.

**Keys.** Create free accounts at Finnhub and Financial Modeling Prep, then paste the keys under "Data sources and keys" on the site. They are saved in your browser only, never in this repo. The same panel lets you force one source, which is handy for testing a fallback.

| Other data | Source | When |
| --- | --- | --- |
| Market value, sector, stored closing prices | Nasdaq stock list and quote service | GitHub Action, every weekday evening |
| 10-year Treasury yield | US Treasury daily yield curve | GitHub Action, every weekday evening |
| Greenblatt ranks | Built from prices and the stored SEC copy | Only after a local data build |

The Quotelinks API and Financial Modeling Prep's free plan are for personal, non-commercial use, and their data is never stored in this repo.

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

`python3 -m http.server 8000` serves the same site without the SEC step: the browser fetches company figures from the same online sources as the live site (Quotelinks, then Financial Modeling Prep, then any stored copy). Opening `index.html` straight from disk does not work, because the page loads its data over HTTP.

## Limits

- US filers reporting in US dollars under US GAAP. Foreign companies filing under IFRS are not covered.
- Without a Finnhub key the price is the last stored close, not an intraday quote. You can also type a price in the box.
- Without a local data build, the Greenblatt verdict uses fixed marks (10% earnings yield, 25% return on capital) instead of a rank.
- Banks, insurers and other financial companies do not fit most of these measures; the page says so when it sees one.
- This is a calculator, not investment advice.
