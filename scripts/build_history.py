#!/usr/bin/env python3
"""Store ten years of month-end closing prices for the largest listed companies.

The García method needs a company's average P/E over the last ten years, which takes
past prices. This reads data/prices.json (built by build_data.py), takes the largest
companies by market value, and writes data/px/<TICKER>.json with split-adjusted
month-end closes from Nasdaq's price history.

Run: python3 scripts/build_history.py [--top 1000] [--tickers KO,AAPL]
"""
import argparse
import concurrent.futures
import json
import os
import sys
import urllib.parse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_data as bd  # noqa: E402


def month_ends(symbol, start, end):
    """{'YYYY-MM': last close of that month} for one Nasdaq symbol."""
    url = ("https://api.nasdaq.com/api/quote/" + urllib.parse.quote(symbol, safe="") +
           f"/historical?assetclass=stocks&fromdate={start}&todate={end}&limit=9999")
    data = json.loads(bd.curl_get(url, bd.NASDAQ_HDR, timeout=60, tries=2)).get("data") or {}
    rows = (data.get("tradesTable") or {}).get("rows") or []
    out = {}
    for r in rows:  # newest first: the first row seen for a month is its last trading day
        try:
            mm, _dd, yyyy = r["date"].split("/")
            close = float(str(r["close"]).replace("$", "").replace(",", ""))
        except (KeyError, ValueError):
            continue
        out.setdefault(f"{yyyy}-{mm}", round(close, 4))
    return dict(sorted(out.items()))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", default="data")
    ap.add_argument("--top", type=int, default=1000, help="how many of the largest companies to cover")
    ap.add_argument("--tickers", help="comma-separated tickers to fetch instead of the largest companies")
    args = ap.parse_args()
    import datetime as dt
    today = dt.date.today()
    start = f"{today.year - 11}-{today.month:02d}-01"
    if args.tickers:
        tickers = [bd.norm_ticker(t) for t in args.tickers.split(",") if t.strip()]
    else:
        with open(os.path.join(args.out, "prices.json"), encoding="utf8") as f:
            p = json.load(f)["p"]
        tickers = [t for t, _ in sorted(p.items(), key=lambda kv: -kv[1][1])[:args.top]]

    def one(t):
        try:
            m = month_ends(t.replace("-", "/"), start, today.isoformat())
            return t, m if len(m) >= 12 else None
        except Exception as e:  # noqa: BLE001
            return t, None

    done = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        for t, m in pool.map(one, tickers):
            if m:
                bd.write_json(os.path.join(args.out, "px", t + ".json"), {"t": t, "px": m})
                done += 1
    bd.log("price histories written:", done, "of", len(tickers))
    if done == 0:
        sys.exit(1)


if __name__ == "__main__":
    main()
