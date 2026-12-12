#!/usr/bin/env python3
"""Build the data files the site reads.

Sources (all free, no key):
  - SEC EDGAR bulk XBRL "company facts" (annual 10-K figures for every US filer)
  - SEC ticker list (ticker -> CIK -> company name)
  - Nasdaq stock screener (last price, market value, sector for NASDAQ/NYSE/AMEX)
  - US Treasury daily par yield curve (10-year yield)

Output, under data/:
  f/<TICKER>.json  annual fundamentals for one company (changes only when it files)
  prices.json      last prices, market values, 10-year Treasury yield
  magic.json       Greenblatt earnings-yield and return-on-capital ranks
  tickers.json     [ticker, name] list for search
  status.json      when the data was built and how much of it there is

Run: python3 scripts/build_data.py [--facts-zip PATH] [--out DIR]
"""
import argparse
import datetime as dt
import json
import os
import subprocess
import sys
import tempfile
import time
import urllib.request
import zipfile

UA = os.environ.get("SEC_USER_AGENT", "StockAnalysis research script noreply@example.com")
FACTS_URL = "https://www.sec.gov/Archives/edgar/daily-index/xbrl/companyfacts.zip"
TICKERS_URL = "https://www.sec.gov/files/company_tickers.json"
NASDAQ_URL = "https://api.nasdaq.com/api/screener/stocks?tableonly=true&limit=25&offset=0&download=true"
ANNUAL_FORMS = {"10-K", "10-K/A", "10-KT", "10-K405", "20-F", "20-F/A", "40-F", "40-F/A"}
MAX_YEARS = 11
SPLITS = [1.5, 2, 2.5, 3, 4, 5, 6, 7, 8, 10, 15, 20, 25, 30, 40, 50]

# field -> (kind, unit, [XBRL concepts in priority order])
FIELDS = {
    "rev": ("dur", "USD", ["Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax",
                           "RevenueFromContractWithCustomerIncludingAssessedTax", "SalesRevenueNet",
                           "SalesRevenueGoodsNet", "RevenuesNetOfInterestExpense"]),
    "ni": ("dur", "USD", ["NetIncomeLoss", "NetIncomeLossAvailableToCommonStockholdersBasic", "ProfitLoss"]),
    "op": ("dur", "USD", ["OperatingIncomeLoss"]),
    "pre": ("dur", "USD", ["IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest",
                           "IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments",
                           "IncomeLossFromContinuingOperationsBeforeIncomeTaxesDomestic"]),
    "int": ("dur", "USD", ["InterestExpense", "InterestExpenseNonoperating", "InterestExpenseDebt",
                           "InterestAndDebtExpense"]),
    "gp": ("dur", "USD", ["GrossProfit"]),
    "cor": ("dur", "USD", ["CostOfRevenue", "CostOfGoodsAndServicesSold", "CostOfGoodsSold", "CostOfServices"]),
    "da": ("dur", "USD", ["DepreciationDepletionAndAmortization", "DepreciationAndAmortization",
                          "DepreciationAmortizationAndAccretionNet", "Depreciation"]),
    "capex": ("dur", "USD", ["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets",
                             "PaymentsForCapitalImprovements"]),
    "cfo": ("dur", "USD", ["NetCashProvidedByUsedInOperatingActivities",
                           "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations"]),
    "div": ("dur", "USD", ["PaymentsOfDividendsCommonStock", "PaymentsOfDividends", "PaymentsOfOrdinaryDividends"]),
    "eps": ("dur", "USD/shares", ["EarningsPerShareDiluted", "EarningsPerShareBasicAndDiluted", "EarningsPerShareBasic"]),
    "dps": ("dur", "USD/shares", ["CommonStockDividendsPerShareDeclared", "CommonStockDividendsPerShareCashPaid"]),
    "sh": ("dur", "shares", ["WeightedAverageNumberOfDilutedSharesOutstanding",
                             "WeightedAverageNumberOfSharesOutstandingBasicAndDiluted",
                             "WeightedAverageNumberOfSharesOutstandingBasic"]),
    "assets": ("inst", "USD", ["Assets"]),
    "ca": ("inst", "USD", ["AssetsCurrent"]),
    "cl": ("inst", "USD", ["LiabilitiesCurrent"]),
    "eq": ("inst", "USD", ["StockholdersEquity", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"]),
    "ltd": ("inst", "USD", ["LongTermDebtNoncurrent", "LongTermDebtAndCapitalLeaseObligations", "LongTermDebt",
                            "LongTermNotesPayable", "SeniorNotes"]),
    "std": ("inst", "USD", ["LongTermDebtCurrent", "LongTermDebtAndCapitalLeaseObligationsCurrent", "DebtCurrent",
                            "ShortTermBorrowings"]),
    "cash": ("inst", "USD", ["CashAndCashEquivalentsAtCarryingValue",
                             "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"]),
    "ppe": ("inst", "USD", ["PropertyPlantAndEquipmentNet",
                            "PropertyPlantAndEquipmentAndFinanceLeaseRightOfUseAssetAfterAccumulatedDepreciationAndAmortization"]),
}
OUT_FIELDS = ["rev", "ni", "ebit", "gp", "da", "capex", "cfo", "eps", "dps", "sh",
              "assets", "ca", "cl", "eq", "ltd", "std", "cash", "ppe"]


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def http_get(url, headers, timeout=120, tries=4):
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read()
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(3 * (i + 1))
    raise RuntimeError(f"GET {url} failed: {last}")


def curl_get(url, headers, timeout=90, tries=4):
    cmd = ["curl", "-sS", "--fail", "--compressed", "--max-time", str(timeout), url]
    for k, v in headers.items():
        cmd += ["-H", f"{k}: {v}"]
    last = None
    for i in range(tries):
        p = subprocess.run(cmd, capture_output=True)
        if p.returncode == 0 and p.stdout:
            return p.stdout
        last = p.stderr.decode("utf8", "replace")[-300:]
        time.sleep(4 * (i + 1))
    raise RuntimeError(f"curl {url} failed: {last}")


def norm_ticker(t):
    return t.strip().upper().replace("/", "-").replace(".", "-").replace("^", "-P")


def days(a, b):
    return (dt.date.fromisoformat(b) - dt.date.fromisoformat(a)).days


def series(gaap, kind, unit, names):
    """Annual values keyed by period end date. Earlier names in the list win; latest filing wins."""
    out = {}
    for name in names:
        node = gaap.get(name)
        if not node:
            continue
        entries = node.get("units", {}).get(unit)
        if not entries:
            continue
        cand = {}
        for e in entries:
            if e.get("form") not in ANNUAL_FORMS:
                continue
            end, val = e.get("end"), e.get("val")
            if not end or val is None:
                continue
            start = e.get("start")
            if kind == "dur":
                if not start:
                    continue
                try:
                    d = days(start, end)
                except ValueError:
                    continue
                if not 340 <= d <= 380:
                    continue
            elif start:
                continue
            filed = e.get("filed", "")
            if end not in cand or filed > cand[end][1]:
                cand[end] = (val, filed)
        for end, (val, _) in cand.items():
            out.setdefault(end, val)
    return out


def snap_split(r):
    """Return the split factor if a share-count jump looks like a stock split, else None."""
    if r >= 1.4:
        for s in SPLITS:
            if abs(r - s) / s <= 0.09:
                return s
    elif 0 < r <= 0.72:
        for s in SPLITS:
            if abs(r - 1 / s) * s <= 0.09:
                return 1 / s
    return None


def build_company(facts):
    """Turn one SEC company-facts document into compact annual columns, or None if unusable."""
    gaap = facts.get("facts", {}).get("us-gaap")
    if not gaap:
        return None
    s = {k: series(gaap, kind, unit, names) for k, (kind, unit, names) in FIELDS.items()}
    ends = sorted(set(s["ni"]) | set(s["rev"]))
    # keep one period end per fiscal year (restated/odd periods can add near-duplicates)
    fy = []
    for e in ends:
        if fy and days(fy[-1], e) < 300:
            # prefer the end date that has more fields filled
            score = lambda x: sum(1 for k in s if x in s[k])  # noqa: E731
            if score(e) > score(fy[-1]):
                fy[-1] = e
            continue
        fy.append(e)
    fy = fy[-MAX_YEARS:]
    if len(fy) < 2:
        return None

    def col(k):
        return [s[k].get(e) for e in fy]

    c = {k: col(k) for k in FIELDS}
    n = len(fy)
    # EBIT: operating income, else pre-tax income plus interest
    ebit = []
    for i in range(n):
        v = c["op"][i]
        if v is None and c["pre"][i] is not None:
            v = c["pre"][i] + (c["int"][i] or 0)
        ebit.append(v)
    c["ebit"] = ebit
    # gross profit: reported, else revenue minus cost of revenue
    for i in range(n):
        if c["gp"][i] is None and c["rev"][i] is not None and c["cor"][i] is not None:
            c["gp"][i] = c["rev"][i] - c["cor"][i]
    # capital spending and dividends paid are outflows; store as positive numbers
    for k in ("capex", "div", "da"):
        c[k] = [abs(v) if v is not None else None for v in c[k]]
    # shares: fall back to net income / EPS
    for i in range(n):
        if not c["sh"][i] and c["ni"][i] and c["eps"][i]:
            q = c["ni"][i] / c["eps"][i]
            if q > 0:
                c["sh"][i] = round(q)
    # put older per-share figures on today's share basis (stock splits)
    splits = []
    raw = list(c["sh"])
    cum = 1.0
    for i in range(n - 2, -1, -1):
        a, b = raw[i], raw[i + 1]
        if a and b and a > 0 and b > 0:
            f = snap_split(b / a)
            if f:
                cum *= f
                splits.append([fy[i + 1], round(f, 4)])
        if cum != 1.0:
            if c["sh"][i]:
                c["sh"][i] = round(c["sh"][i] * cum)
            if c["eps"][i] is not None:
                c["eps"][i] = round(c["eps"][i] / cum, 4)
            if c["dps"][i] is not None:
                c["dps"][i] = round(c["dps"][i] / cum, 4)
    # dividends per share: reported, else total paid / shares
    for i in range(n):
        if c["dps"][i] is None and c["div"][i] is not None and c["sh"][i]:
            c["dps"][i] = round(c["div"][i] / c["sh"][i], 4)
    if not any(v is not None for v in c["ni"]) or not any(c["sh"]):
        return None
    out = {"fy": fy}
    for k in OUT_FIELDS:
        out[k] = c[k]
    if splits:
        out["splits"] = splits
    return out


def last(col):
    return col[-1] if col else None


def magic_inputs(co, price):
    """Greenblatt's two ratios from the latest year. Returns (earnings yield, return on capital, market value)."""
    ebit, sh = last(co["ebit"]), last(co["sh"])
    if ebit is None or not sh or not price:
        return None
    mcap = price * sh
    cash = last(co["cash"]) or 0
    std = last(co["std"]) or 0
    ev = mcap + (last(co["ltd"]) or 0) + std - cash
    ca, cl, ppe = last(co["ca"]), last(co["cl"]), last(co["ppe"])
    if ca is None or cl is None:
        return None
    capital = max(0.0, (ca - cash) - (cl - std)) + (ppe or 0)
    if ev <= 0 or capital <= 0:
        return None
    return ebit / ev, ebit / capital, mcap


def fetch_prices():
    """{ticker: [price, market value, sector, industry]} from the Nasdaq screener."""
    hdr = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
           "Accept": "application/json, text/plain, */*", "Accept-Language": "en-US,en;q=0.9",
           "Origin": "https://www.nasdaq.com", "Referer": "https://www.nasdaq.com/"}
    rows = json.loads(curl_get(NASDAQ_URL, hdr))["data"]["rows"]
    out = {}
    for r in rows:
        try:
            price = float(str(r.get("lastsale", "")).replace("$", "").replace(",", ""))
        except ValueError:
            continue
        if price <= 0:
            continue
        try:
            mcap = float(r.get("marketCap") or 0)
        except ValueError:
            mcap = 0.0
        out[norm_ticker(r["symbol"])] = [price, mcap, (r.get("sector") or "").strip(), (r.get("industry") or "").strip()]
    return out


def fetch_treasury10():
    for year in (dt.date.today().year, dt.date.today().year - 1):
        url = ("https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/"
               f"{year}/all?type=daily_treasury_yield_curve&field_tdr_date_value={year}&page&_format=csv")
        try:
            text = http_get(url, {"User-Agent": "Mozilla/5.0"}, timeout=60, tries=2).decode("utf8", "replace")
            lines = [ln for ln in text.splitlines() if ln.strip()]
            head = [h.strip().strip('"') for h in lines[0].split(",")]
            i = head.index("10 Yr")
            row = [x.strip().strip('"') for x in lines[1].split(",")]
            return float(row[i]), row[0]
        except Exception as e:  # noqa: BLE001
            log("treasury fetch failed:", e)
    return None, None


def write_json(path, obj):
    text = json.dumps(obj, separators=(",", ":"), ensure_ascii=False)
    try:
        with open(path, encoding="utf8") as f:
            if f.read() == text:
                return False
    except FileNotFoundError:
        pass
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf8") as f:
        f.write(text)
    return True


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--facts-zip")
    ap.add_argument("--out", default="data")
    args = ap.parse_args()
    out = args.out
    sec_hdr = {"User-Agent": UA, "Accept-Encoding": "identity"}

    # 1. prices (optional: the site still works from filings alone, asking for a price)
    old_prices = {}
    try:
        with open(os.path.join(out, "prices.json"), encoding="utf8") as f:
            old_prices = json.load(f)
    except (FileNotFoundError, ValueError):
        pass
    prices, prices_ok = {}, True
    try:
        prices = fetch_prices()
        log("prices:", len(prices))
        if len(prices) < 2000:
            raise RuntimeError("price list too short")
    except Exception as e:  # noqa: BLE001
        log("PRICE FETCH FAILED, keeping previous prices:", e)
        prices_ok = False
    t10, t10_date = fetch_treasury10()
    log("treasury 10y:", t10, t10_date)

    # 2. ticker -> CIK
    tick = json.loads(http_get(TICKERS_URL, sec_hdr))
    by_cik = {}
    for row in tick.values():
        by_cik.setdefault(int(row["cik_str"]), []).append((norm_ticker(row["ticker"]), row["title"]))
    log("ciks with tickers:", len(by_cik))

    # 3. bulk company facts
    zpath = args.facts_zip
    if not zpath:
        zpath = os.path.join(os.environ.get("RUNNER_TEMP", tempfile.gettempdir()), "companyfacts.zip")
        log("downloading company facts…")
        subprocess.run(["curl", "-sS", "--fail", "-L", "--retry", "4", "--retry-delay", "10", "-H", f"User-Agent: {UA}",
                        "-o", zpath, FACTS_URL], check=True)
        log("downloaded", os.path.getsize(zpath) // 2**20, "MB")

    names, changed, written, magic_rows = [], 0, 0, []
    with zipfile.ZipFile(zpath) as z:
        for info in z.infolist():
            nm = os.path.basename(info.filename)
            if not (nm.startswith("CIK") and nm.endswith(".json")):
                continue
            try:
                cik = int(nm[3:-5])
            except ValueError:
                continue
            tickers = by_cik.get(cik)
            if not tickers:
                continue
            try:
                co = build_company(json.loads(z.read(info)))
            except Exception as e:  # noqa: BLE001
                log("skip", nm, e)
                continue
            if not co:
                continue
            primary = tickers[0][0]
            keep = [t for t, _ in tickers if t == primary or t in prices]
            pr = prices.get(primary) or next((prices[t] for t in keep if t in prices), None)
            base = {"n": tickers[0][1], "cik": cik, "sec": pr[2] if pr else "", "ind": pr[3] if pr else ""}
            for t in keep:
                doc = {"t": t}
                doc.update(base)
                doc.update(co)
                if write_json(os.path.join(out, "f", t + ".json"), doc):
                    changed += 1
                written += 1
                names.append([t, tickers[0][1]])
            if pr:
                m = magic_inputs(co, pr[0])
                sector = pr[2].lower()
                if m and m[2] >= 100e6 and not any(x in sector for x in ("financ", "utilit", "real estate")):
                    magic_rows.append((primary, keep, m[0], m[1]))
    log("companies written:", written, "changed:", changed)

    # 4. Greenblatt ranks: best earnings yield = 1, best return on capital = 1, add them up
    def ranks(idx):
        order = sorted(range(len(magic_rows)), key=lambda i: -magic_rows[i][idx])
        r = [0] * len(magic_rows)
        for pos, i in enumerate(order):
            r[i] = pos + 1
        return r
    ey_r, roc_r = ranks(2), ranks(3)
    combo = sorted(range(len(magic_rows)), key=lambda i: (ey_r[i] + roc_r[i], ey_r[i]))
    final = [0] * len(magic_rows)
    for pos, i in enumerate(combo):
        final[i] = pos + 1
    magic = {}
    for i, (_, keep, _ey, _roc) in enumerate(magic_rows):
        for t in keep:
            magic[t] = [ey_r[i], roc_r[i], final[i]]

    today = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d")
    names.sort()
    write_json(os.path.join(out, "tickers.json"), names)
    if prices_ok:
        if t10 is None:
            t10, t10_date = old_prices.get("t10"), old_prices.get("t10Date")
        write_json(os.path.join(out, "prices.json"),
                   {"asOf": today, "t10": t10, "t10Date": t10_date,
                    "p": {t: [v[0], round(v[1])] for t, v in sorted(prices.items())}})
        write_json(os.path.join(out, "magic.json"), {"asOf": today, "n": len(magic_rows), "r": magic})
    write_json(os.path.join(out, "status.json"),
               {"built": today, "companies": written, "pricesOk": prices_ok, "ranked": len(magic_rows)})
    if written < 1000 and not args.facts_zip:
        log("too few companies; something is wrong")
        sys.exit(1)


if __name__ == "__main__":
    main()
