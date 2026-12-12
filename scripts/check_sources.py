#!/usr/bin/env python3
"""Print what each free price source reports for a few shares, to compare freshness.

Run: python3 scripts/check_sources.py
"""
import json
import sys
import os

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_data as bd  # noqa: E402

SYMS = ["AAPL", "KO", "MSFT"]
HDR = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
       "Accept": "application/json, text/plain, */*", "Accept-Language": "en-US,en;q=0.9",
       "Origin": "https://www.nasdaq.com", "Referer": "https://www.nasdaq.com/"}


def show(name, fn):
    try:
        print(f"{name}: {fn()}", flush=True)
    except Exception as e:  # noqa: BLE001
        print(f"{name}: FAILED {str(e)[:160]}", flush=True)


def screener(extra):
    d = json.loads(bd.curl_get("https://api.nasdaq.com/api/screener/stocks?tableonly=true&limit=10000&offset=0" + extra, HDR, tries=2))["data"]
    rows = d.get("rows") or (d.get("table") or {}).get("rows") or []
    got = {r["symbol"]: r.get("lastsale") for r in rows if r.get("symbol") in SYMS}
    return f"{len(rows)} rows, {got}, asOf={d.get('asOf') or d.get('asof')}"


def quote(sym):
    d = json.loads(bd.curl_get(f"https://api.nasdaq.com/api/quote/{sym}/info?assetclass=stocks", HDR, tries=2))["data"]
    p = d.get("primaryData") or {}
    return f"{p.get('lastSalePrice')} at {p.get('lastTradeTimestamp')} status={d.get('marketStatus')}"


def stooq():
    s = "+".join(x.lower() + ".us" for x in SYMS)
    return bd.http_get(f"https://stooq.com/q/l/?s={s}&f=sd2t2c&h&e=csv", {"User-Agent": "Mozilla/5.0"}, timeout=30, tries=2).decode()[:300].replace("\r\n", " | ")


def watchlist():
    q = "&".join(f"symbol={x.lower()}%7cstocks" for x in SYMS + ["BRK/B".lower().replace("/", "%2F")])
    d = json.loads(bd.curl_get("https://api.nasdaq.com/api/quote/watchlist?" + q, HDR, tries=2))
    rows = (d.get("data") or [])
    return json.dumps(rows)[:900]


def history(sym):
    raw = bd.curl_get(f"https://api.nasdaq.com/api/quote/{sym}/historical?assetclass=stocks&fromdate=2016-01-01&todate=2026-12-12&limit=9999", HDR, tries=2)
    rows = (((json.loads(raw).get("data") or {}).get("tradesTable") or {}).get("rows")) or []
    pick = [r for r in rows if r.get("date", "").startswith("12/29/2023") or r.get("date", "").startswith("12/30/2016")]
    return f"{len(raw)} bytes, {len(rows)} rows, newest {rows[0] if rows else None}, oldest {rows[-1] if rows else None}, picks {pick}"


for s in ["AAPL", "NVDA"]:
    show(f"nasdaq history {s}", lambda s=s: history(s))
show("nasdaq watchlist (batch)", watchlist)
show("nasdaq screener (download)", lambda: screener("&download=true"))
show("nasdaq screener (live table)", lambda: screener(""))
for s in SYMS:
    show(f"nasdaq quote {s}", lambda s=s: quote(s))
show("stooq", stooq)
