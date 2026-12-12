#!/usr/bin/env python3
"""Run the site on your computer in live mode.

Every click on Analyse fetches that company's filings from the SEC and the latest
Nasdaq quote at that moment, so the report is always current. Nothing is stored.

    export SEC_USER_AGENT="Your Name you@example.com"
    python3 scripts/serve.py            # then open http://localhost:8000

Greenblatt ranks still come from data/magic.json (a rank needs every company at once).
"""
import json
import os
import sys
import threading
import time
import urllib.parse
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_data as bd  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_cache, _lock = {}, threading.Lock()


def cached(key, ttl, fn):
    """Return fn() and remember it for ttl seconds."""
    with _lock:
        hit = _cache.get(key)
        if hit and time.time() - hit[0] < ttl:
            return hit[1]
    val = fn()
    with _lock:
        _cache[key] = (time.time(), val)
    return val


def sec_headers():
    return {"User-Agent": bd.UA, "Accept-Encoding": "identity"}


def ticker_map():
    def load():
        rows = json.loads(bd.http_get(bd.TICKERS_URL, sec_headers(), tries=2))
        out = {}
        for r in rows.values():
            out.setdefault(bd.norm_ticker(r["ticker"]), (int(r["cik_str"]), r["title"]))
        return out
    return cached("tickers", 86400, load)


def company(ticker):
    t = bd.norm_ticker(ticker)
    tm = ticker_map()
    if t not in tm:
        return 404, {"error": "not_found"}
    cik, name = tm[t]
    facts = cached(("facts", cik), 600, lambda: json.loads(
        bd.http_get(f"https://data.sec.gov/api/xbrl/companyfacts/CIK{cik:010d}.json", sec_headers(), tries=2)))
    co = bd.build_company(facts)
    if not co:
        return 404, {"error": "not_found"}
    try:
        prices = cached("prices", 3600, lambda: bd.fetch_prices(refresh=False))
    except Exception as e:  # noqa: BLE001
        bd.log("price list fetch failed:", e)
        prices = {}
    t10, t10_date = cached("t10", 3600, bd.fetch_treasury10)
    pr = prices.get(t)
    if pr:
        # the list supplies market value and sector; the latest trade comes from the quote endpoint
        try:
            q = cached(("quote", t), 30, lambda: bd.fresh_quotes([t.replace("-", "/")])).get(t)
            if q:
                pr = [q[0], pr[1] * q[0] / pr[0], pr[2], pr[3], q[1]]
        except Exception as e:  # noqa: BLE001
            bd.log("quote fetch failed:", e)
    doc = {"t": t, "n": name, "cik": cik, "sec": pr[2] if pr else "", "ind": pr[3] if pr else ""}
    doc.update(co)
    return 200, {"doc": doc, "price": [pr[0], round(pr[1])] if pr else None, "t10": t10, "t10Date": t10_date,
                 "fetched": time.strftime("%Y-%m-%d %H:%M")}


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def do_GET(self):
        url = urllib.parse.urlparse(self.path)
        if url.path != "/api/company":
            return super().do_GET()
        q = urllib.parse.parse_qs(url.query).get("t", [""])[0]
        try:
            code, body = company(q)
        except Exception as e:  # noqa: BLE001
            bd.log("live fetch failed:", e)
            code, body = 502, {"error": "source_unreachable", "detail": str(e)[:200]}
        data = json.dumps(body, separators=(",", ":")).encode("utf8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)


def main():
    if "@" not in bd.UA or "example.com" in bd.UA:
        sys.exit("Set SEC_USER_AGENT to your name and email first, e.g.  export SEC_USER_AGENT=\"Jane Doe jane@gmail.com\"")
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    print(f"Live mode: open http://localhost:{port}  (Ctrl+C to stop)")
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()


if __name__ == "__main__":
    main()
