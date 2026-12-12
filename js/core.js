/* StockAnalysis core: data loading, formatting and the five valuation methods.
   Every method takes a context {co, price, mcap, t10, fin, magic} and returns
   {state: "good" | "warn" | "bad" | "na", stamp, summary, kpis, checks, work, table, inputs, notes}. */
(function (root) {
  "use strict";
  var SA = {};
  var cache = {};

  function getJSON(path) {
    if (!cache[path]) {
      cache[path] = fetch(path, { cache: "no-cache" }).then(function (r) {
        if (!r.ok) throw Object.assign(new Error("HTTP " + r.status), { status: r.status });
        return r.json();
      });
      cache[path].catch(function () { delete cache[path]; });
    }
    return cache[path];
  }
  SA.getJSON = getJSON;

  SA.normTicker = function (s) {
    return String(s || "").trim().toUpperCase().replace(/[.\/\s]+/g, "-").replace(/[^A-Z0-9-]/g, "");
  };

  /* ---------- formatting ---------- */
  function ok(v) { return typeof v === "number" && isFinite(v); }
  function money(v) {
    if (!ok(v)) return "n/a";
    var a = Math.abs(v), d = a < 1000 ? 2 : 0;
    return (v < 0 ? "-$" : "$") + a.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function big(v) {
    if (!ok(v)) return "n/a";
    var a = Math.abs(v), s = v < 0 ? "-$" : "$";
    if (a >= 1e12) return s + (a / 1e12).toFixed(2) + "T";
    if (a >= 1e9) return s + (a / 1e9).toFixed(1) + "B";
    if (a >= 1e6) return s + (a / 1e6).toFixed(0) + "M";
    return s + a.toLocaleString("en-US", { maximumFractionDigits: 0 });
  }
  function pct(v, d) { return ok(v) ? (v * 100).toFixed(d == null ? 1 : d) + "%" : "n/a"; }
  function num(v, d) { return ok(v) ? v.toFixed(d == null ? 1 : d) : "n/a"; }
  function pad(label, value) { return (label + "                              ").slice(0, 30) + value; }
  SA.fmt = { money: money, big: big, pct: pct, num: num };

  /* ---------- data ---------- */
  var COLS = ["rev", "ni", "ebit", "gp", "da", "capex", "cfo", "eps", "dps", "sh", "assets", "ca", "cl", "eq", "ltd", "std", "cash", "ppe", "gw", "intang", "sbc"];

  function Company(doc) {
    this.t = doc.t; this.name = doc.n; this.cik = doc.cik; this.sector = doc.sec || ""; this.industry = doc.ind || "";
    this.filed = doc.filed || ""; this.ttm = !!doc.ttm; this.fy = doc.fy || []; this.n = this.fy.length; this.c = {};
    for (var i = 0; i < COLS.length; i++) this.c[COLS[i]] = (doc[COLS[i]] || []).slice();
  }
  /* value of a field `back` years before the latest year, or null */
  Company.prototype.v = function (k, back) {
    var i = this.n - 1 - (back || 0);
    var x = i >= 0 ? this.c[k][i] : null;
    return ok(x) ? x : null;
  };
  Company.prototype.year = function (back) {
    var e = this.fy[this.n - 1 - (back || 0)];
    return e ? e.slice(0, 4) : "?";
  };
  /* label of a period: "FY 2025", or "12 months to 2026-10" for trailing figures */
  Company.prototype.period = function (back) {
    var e = this.fy[this.n - 1 - (back || 0)];
    return !e ? "?" : this.ttm ? "12 months to " + e.slice(0, 7) : "FY " + e.slice(0, 4);
  };
  /* last `count` values of a field, oldest first, nulls kept */
  Company.prototype.tail = function (k, count) {
    return this.c[k].slice(Math.max(0, this.n - count)).map(function (x) { return ok(x) ? x : null; });
  };

  function snapSplit(r) {
    var list = [1.5, 2, 3, 4, 5, 6, 7, 8, 10, 15, 20, 25, 30, 40, 50];
    for (var i = 0; i < list.length; i++) {
      if (Math.abs(r - list[i]) / list[i] <= 0.06) return list[i];
      if (Math.abs(r - 1 / list[i]) * list[i] <= 0.06) return 1 / list[i];
    }
    return null;
  }

  /* Load everything needed for one ticker. Rejects with {code: "not_found" | "no_data"}. */
  SA.load = async function (ticker, priceOverride) {
    var t = SA.normTicker(ticker);
    if (!t) throw { code: "not_found" };
    var doc = null, live = null, prices = null, magic = null;
    /* Live mode: when the site is served by scripts/serve.py on this computer, fetch fresh data on every click. */
    if (SA.isLocal()) {
      try {
        var r = await fetch("api/company?t=" + encodeURIComponent(t), { cache: "no-store" });
        if (r.status === 404 && (r.headers.get("content-type") || "").indexOf("json") >= 0) throw { code: "not_found" };
        if (r.ok) { live = await r.json(); doc = live.doc; prices = { asOf: live.fetched, t10: live.t10, t10Date: live.t10Date, p: {} }; if (live.price) prices.p[t] = live.price; }
        else if (r.status === 502) throw { code: "source_unreachable" };
      } catch (e) { if (e && e.code) throw e; /* plain file server: fall back to the stored files */ }
    }
    /* Hosted site. Company figures come from the first source that answers:
       1. Quotelinks (live, last twelve months)  2. Financial Modeling Prep (needs a free key, full fiscal years)
       3. the copy of SEC filings stored in this repo (full fiscal years, as old as its last build). */
    var source = live ? "local" : null, why = {};
    if (!doc) {
      var pref = SA.settings.get("src") || "auto";
      var order = pref === "auto" ? ["quotelinks", "fmp", "sec"] : [pref];
      for (var oi = 0; oi < order.length && !doc; oi++) {
        var name = order[oi];
        try {
          if (name === "quotelinks") doc = await quotelinks(t);
          else if (name === "fmp") {
            var fk = SA.settings.get("fmp");
            if (!fk) { why.fmp = "no_key"; continue; }
            doc = await fmp(t, fk);
          } else doc = await getJSON("data/f/" + t + ".json");
          source = name;
        } catch (e) { why[name] = (e && e.code) || (name === "sec" ? "missing" : "source_unreachable"); }
      }
      if (!doc) {
        var gone = function (n) { return why[n] === "not_found" || why[n] === "missing"; };
        /* unknown company when the source that was asked says so; otherwise the sources themselves failed */
        if (order[0] === "quotelinks" ? why.quotelinks === "not_found" : gone(order[0])) throw { code: "not_found", why: why };
        throw { code: "sources_down", why: why };
      }
      try { prices = await getJSON("data/prices.json"); } catch (e) { /* prices are optional */ }
    }
    var co = new Company(doc), notes = [];
    /* say plainly when the figures are not the live ones */
    var reason = why.quotelinks === "busy" ? "is over its request limit" : why.quotelinks === "not_found" ? "does not cover this company" : "could not be reached";
    if (source === "fmp") notes.push({ warn: false, text: "Backup figures. " + (why.quotelinks ? "The main data service " + reason + ", so these" : "These") + " come from Financial Modeling Prep. They are full fiscal years (latest: " + co.period(0) + "), not the last twelve months." });
    if (source === "sec") {
      var builtOn = null;
      try { builtOn = (await getJSON("data/status.json")).filingsAsOf; } catch (e) { /* unknown */ }
      var fmpWhy = why.fmp === "no_key" ? " and no Financial Modeling Prep key is saved" : why.fmp === "fmp_limit" ? " and the Financial Modeling Prep daily limit is used up" : why.fmp ? " and Financial Modeling Prep did not answer" : "";
      notes.push({ warn: true, text: "Not up to date. " + (why.quotelinks ? "The main data service " + reason + fmpWhy + ", so this" : "This") + " uses the copy of SEC filings stored on " + (builtOn || "an unknown date") + ". It holds full fiscal years (latest: " + co.period(0) + ") and misses anything filed since, so the verdicts may be out of date." });
    }
    try { magic = await getJSON("data/magic.json"); } catch (e) { /* ranks are optional */ }
    var row = prices && prices.p ? prices.p[t] : null;
    var listedPrice = row ? row[0] : null, listedCap = row ? row[1] : null;
    var sh = co.v("sh");
    if (listedPrice && listedCap > 0 && sh) {
      var f = snapSplit(listedCap / listedPrice / sh);
      if (f) {
        for (var i = 0; i < co.n; i++) {
          if (ok(co.c.sh[i])) co.c.sh[i] *= f;
          if (ok(co.c.eps[i])) co.c.eps[i] /= f;
          if (ok(co.c.dps[i])) co.c.dps[i] /= f;
        }
        notes.push("Per-share figures are adjusted for an apparent " + (f > 1 ? f + "-for-1 split" : "1-for-" + Math.round(1 / f) + " reverse split") + " since the last annual report.");
      } else {
        var r = listedCap / listedPrice / sh;
        if (r > 1.6 || r < 0.6) notes.push("The share count in the filings and the listed market value disagree. This can mean several share classes or a large recent share issue, so treat per-share results with care.");
      }
    }
    var isOverride = ok(priceOverride) && priceOverride > 0, price = isOverride ? priceOverride : listedPrice;
    var priceLive = false, priceTime = null, hk = SA.settings.get("finnhub");
    if (!isOverride && hk && source !== "local") {
      try { var q = await finnhubQuote(t, hk); price = q.price; priceLive = true; priceTime = q.time; }
      catch (e) { why.finnhub = (e && e.code) || "source_unreachable"; }
    }
    sh = co.v("sh");
    /* shares outstanding today: listed market value / listed price when it agrees with the filings, else the filings' diluted count */
    var shNow = sh;
    if (listedPrice && listedCap > 0) {
      var s2 = listedCap / listedPrice;
      if (!sh || (s2 / sh > 0.6 && s2 / sh < 1.6)) shNow = s2;
    }
    var lastEnd = co.fy[co.n - 1] || "", stale = !(parseInt(lastEnd.slice(0, 4), 10) >= new Date().getFullYear() - 1);
    var fin = /financ/i.test(co.sector);
    if (fin) notes.push("This is a financial company. Banks and insurers do not fit measures built on working capital, debt and capital spending, so read these results with caution.");
    return {
      co: co, t: t, price: price, listedPrice: listedPrice, priceIsOverride: isOverride, priceLive: priceLive, priceTime: priceTime, source: source, why: why,
      sh: shNow || null, mcap: price && shNow ? price * shNow : null,
      t10: prices && ok(prices.t10) ? prices.t10 / 100 : null, t10Date: prices ? prices.t10Date : null,
      priceOld: !!(row && row[2] === 0) && !isOverride && !priceLive, stale: stale, asOf: prices ? prices.asOf : null, live: !!live, liveSource: live ? (live.source || "local") : null, fin: fin, notes: notes,
      magic: magic && magic.r && magic.r[t] ? { ey: magic.r[t][0], roc: magic.r[t][1], rank: magic.r[t][2], n: magic.n, asOf: magic.asOf } : null,
      magicLoaded: !!magic
    };
  };

  /* keys and preferences live in this browser only (localStorage); they are never written to the repo */
  SA.settings = {
    get: function (k) {
      if (k === "src" && typeof location !== "undefined") { var u = new URLSearchParams(location.search).get("src"); if (u) return u; }
      try { return localStorage.getItem("sa:" + k) || ""; } catch (e) { return ""; }
    },
    set: function (k, v) { try { if (v) localStorage.setItem("sa:" + k, v); else localStorage.removeItem("sa:" + k); } catch (e) { /* no storage */ } }
  };

  /* ---------- live price: Finnhub quote (free key, 60 calls a minute) ---------- */
  async function finnhubQuote(t, key) {
    var r = await fetch("https://finnhub.io/api/v1/quote?symbol=" + encodeURIComponent(t.replace(/-/g, ".")) + "&token=" + encodeURIComponent(key));
    if (r.status === 401 || r.status === 403) throw { code: "finnhub_key" };
    if (r.status === 429) throw { code: "finnhub_limit" };
    if (!r.ok) throw { code: "source_unreachable" };
    var q = await r.json();
    if (!ok(q.c) || q.c <= 0) throw { code: "not_found" };
    var d = q.t ? new Date(q.t * 1000) : null;
    return { price: q.c, time: d ? d.toISOString().slice(0, 16).replace("T", " ") + " UTC" : null };
  }

  /* ---------- backup figures: Financial Modeling Prep (free key, 250 calls a day, full fiscal years) ---------- */
  async function fmpGet(path, t, key) {
    var r = await fetch("https://financialmodelingprep.com/stable/" + path + (path.indexOf("?") >= 0 ? "&" : "?") + "symbol=" + encodeURIComponent(t.replace(/-/g, ".")) + "&apikey=" + encodeURIComponent(key));
    if (r.status === 401 || r.status === 403) throw { code: "fmp_key" };
    if (r.status === 429) throw { code: "fmp_limit" };
    if (r.status === 402) throw { code: "fmp_plan" };
    var body = null;
    try { body = await r.json(); } catch (e) { throw { code: "source_unreachable" }; }
    if (body && !Array.isArray(body) && body["Error Message"]) throw { code: /limit/i.test(body["Error Message"]) ? "fmp_limit" : /premium|plan|subscription/i.test(body["Error Message"]) ? "fmp_plan" : "fmp_key" };
    if (!r.ok) throw { code: "source_unreachable" };
    return body;
  }
  function pick(o) {
    for (var i = 1; i < arguments.length; i++) { var v = o ? o[arguments[i]] : null; if (ok(v)) return v; }
    return null;
  }
  async function fmp(t, key) {
    var inc = await fmpGet("income-statement?period=annual&limit=5", t, key);
    if (!Array.isArray(inc) || !inc.length) throw { code: "not_found" };
    var bal = await fmpGet("balance-sheet-statement?period=annual&limit=5", t, key);
    var cf = await fmpGet("cash-flow-statement?period=annual&limit=5", t, key);
    var prof = null;
    try { prof = (await fmpGet("profile", t, key))[0] || null; } catch (e) { /* profile is optional */ }
    if (inc[0].reportedCurrency && inc[0].reportedCurrency !== "USD") throw { code: "not_found" };
    function byDate(list) { var m = {}; (Array.isArray(list) ? list : []).forEach(function (x) { if (x.date) m[String(x.date).slice(0, 10)] = x; }); return m; }
    var B = byDate(bal), C = byDate(cf);
    var ps = inc.filter(function (x) { return x.date; }).sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    if (ps.length < 2) throw { code: "not_found" };
    var ends = ps.map(function (x) { return String(x.date).slice(0, 10); });
    function I(f) { return ps.map(function (x, i) { return f(x, B[ends[i]] || {}, C[ends[i]] || {}); }); }
    var doc = {
      t: t, n: (prof && prof.companyName) || t, cik: +inc[0].cik || null, sec: String((prof && prof.sector) || "").slice(0, 80), ind: String((prof && prof.industry) || "").slice(0, 80),
      fy: ends, filed: String(ps[ps.length - 1].filingDate || ps[ps.length - 1].acceptedDate || "").slice(0, 10), ttm: false
    };
    function absn(v) { return ok(v) ? Math.abs(v) : null; }
    doc.rev = I(function (x) { return pick(x, "revenue"); });
    doc.ni = I(function (x) { return pick(x, "netIncome"); });
    doc.ebit = I(function (x) { var op = pick(x, "operatingIncome", "ebit"); return op != null ? op : pick(x, "incomeBeforeTax") != null ? pick(x, "incomeBeforeTax") + (pick(x, "interestExpense") || 0) : null; });
    doc.gp = I(function (x) { return pick(x, "grossProfit"); });
    doc.da = I(function (x, b, c) { return absn(pick(c, "depreciationAndAmortization") != null ? pick(c, "depreciationAndAmortization") : pick(x, "depreciationAndAmortization")); });
    doc.capex = I(function (x, b, c) { return absn(pick(c, "capitalExpenditure", "investmentsInPropertyPlantAndEquipment")); });
    doc.cfo = I(function (x, b, c) { return pick(c, "netCashProvidedByOperatingActivities", "operatingCashFlow"); });
    doc.sbc = I(function (x, b, c) { return absn(pick(c, "stockBasedCompensation")); });
    doc.eps = I(function (x) { return pick(x, "epsDiluted", "epsdiluted", "eps"); });
    doc.sh = I(function (x) { return pick(x, "weightedAverageShsOutDil", "weightedAverageShsOut"); });
    doc.dps = I(function (x, b, c) { var d = absn(pick(c, "commonDividendsPaid", "netDividendsPaid", "dividendsPaid")), sh = pick(x, "weightedAverageShsOutDil", "weightedAverageShsOut"); return d != null && sh ? d / sh : null; });
    doc.assets = I(function (x, b) { return pick(b, "totalAssets"); });
    doc.ca = I(function (x, b) { return pick(b, "totalCurrentAssets"); });
    doc.cl = I(function (x, b) { return pick(b, "totalCurrentLiabilities"); });
    doc.eq = I(function (x, b) { return pick(b, "totalStockholdersEquity", "totalEquity"); });
    doc.ltd = I(function (x, b) { return pick(b, "longTermDebt"); });
    doc.std = I(function (x, b) { return pick(b, "shortTermDebt"); });
    doc.cash = I(function (x, b) { return pick(b, "cashAndCashEquivalents"); });
    doc.ppe = I(function (x, b) { return pick(b, "propertyPlantEquipmentNet"); });
    doc.gw = I(function (x, b) { return pick(b, "goodwill"); });
    doc.intang = I(function (x, b) { return pick(b, "intangibleAssets"); });
    /* figures are as first reported: put older per-share numbers on today's share basis when the share count jumps like a split */
    var cum = 1, raw = doc.sh.slice();
    for (var i = ps.length - 2; i >= 0; i--) {
      if (raw[i] > 0 && raw[i + 1] > 0) { var f = snapSplit(raw[i + 1] / raw[i]); if (f) cum *= f; }
      if (cum !== 1) {
        if (ok(doc.sh[i])) doc.sh[i] *= cum;
        if (ok(doc.eps[i])) doc.eps[i] /= cum;
        if (ok(doc.dps[i])) doc.dps[i] /= cum;
      }
    }
    return doc;
  }

  SA.isLocal = function () {
    return typeof location !== "undefined" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  };

  /* ---------- live filings: Quotelinks SEC Fundamentals API (free, no key, built nightly from SEC EDGAR) ---------- */
  var QL = "https://api.quotelinks.com/v1/";
  async function qlGet(path) {
    var key = "ql:" + path, now = Date.now();
    try {
      var hit = JSON.parse(sessionStorage.getItem(key) || "null");
      if (hit && now - hit.at < 3600e3) return hit.body;   /* the API asks callers to cache for an hour */
    } catch (e) { /* no storage */ }
    var r = await fetch(QL + path);
    if (r.status === 404) throw { code: "not_found" };
    if (!r.ok) throw { code: r.status === 429 ? "busy" : "source_unreachable" };
    var body = await r.json();
    try { sessionStorage.setItem(key, JSON.stringify({ at: now, body: body })); } catch (e) { /* too big or no storage */ }
    return body;
  }
  function n0(v) { return ok(v) ? v : null; }
  async function quotelinks(t) {
    var res = await Promise.all([
      qlGet("financials/" + encodeURIComponent(t) + "?period=ttm").catch(function (e) { if (e && e.code === "not_found") throw e; return null; }),
      qlGet("company/" + encodeURIComponent(t)).catch(function () { return null; })]);
    var fin = res[0], prof = res[1], ttm = true, ps = [];
    if (fin && fin.periods && fin.periods.length) {
      /* newest trailing-twelve-month period, then the same quarter of each earlier year */
      var all = fin.periods.filter(function (p) { return p.end; }).sort(function (a, b) { return a.end < b.end ? 1 : -1; });
      var p0 = all[0];
      ps = [p0];
      for (var k = 1; k <= 10; k++) {
        var prev = all.filter(function (p) { return p.fiscal_period === p0.fiscal_period && p.fiscal_year === p0.fiscal_year - k; })[0];
        if (!prev) break;
        ps.unshift(prev);
      }
    }
    if (ps.length < 2) {
      /* no quarterly filings (some foreign filers): fall back to full fiscal years */
      fin = await qlGet("financials/" + encodeURIComponent(t)); ttm = false;
      ps = (fin.periods || []).filter(function (p) { return p.fiscal_period === "FY" && p.end; })
        .sort(function (a, b) { return a.end < b.end ? -1 : 1; }).slice(-11);
    }
    if (fin.currency && fin.currency !== "USD") throw { code: "not_found" };
    if (ps.length < 2) throw { code: "not_found" };
    var ind = prof && prof.industry ? prof.industry : {}, sic = +ind.sic || 0;
    var doc = {
      t: t, n: fin.name || t, cik: fin.cik, ind: String(ind.title || "").slice(0, 80),
      sec: sic >= 4900 && sic <= 4999 && !(sic >= 4950 && sic <= 4959) ? "Utilities" : String(ind.division_title || "").slice(0, 80),
      fy: ps.map(function (p) { return String(p.end).slice(0, 10); }),
      filed: String(ps[ps.length - 1].filed || "").slice(0, 10), ttm: ttm
    };
    function col(f) { return ps.map(f); }
    doc.rev = col(function (p) { return n0(p.revenue); });
    doc.ni = col(function (p) { return n0(p.net_income); });
    doc.ebit = col(function (p) { return ok(p.operating_income) ? p.operating_income : ok(p.pretax_income) ? p.pretax_income + (p.interest_expense || 0) : null; });
    doc.gp = col(function (p) { return ok(p.gross_profit) ? p.gross_profit : ok(p.revenue) && ok(p.cost_of_revenue) ? p.revenue - p.cost_of_revenue : null; });
    doc.da = col(function (p) { return ok(p.dna) ? Math.abs(p.dna) : null; });
    doc.capex = col(function (p) { return ok(p.capex) ? Math.abs(p.capex) : null; });
    doc.cfo = col(function (p) { return n0(p.cfo); });
    doc.eps = col(function (p) { return ok(p.eps_diluted) ? p.eps_diluted : n0(p.eps_basic); });
    /* trailing periods carry no weighted share count, so derive it from net income and EPS (both split-adjusted) */
    doc.sh = col(function (p, i) {
      var e = doc.eps[i], implied = ok(p.net_income) && ok(e) && Math.abs(e) >= 0.01 && p.net_income / e > 0 ? Math.round(p.net_income / e) : null;
      return n0(p.shares_diluted) || implied || n0(p.shares_basic) || n0(p.shares_outstanding);
    });
    doc.dps = col(function (p, i) { return ok(p.dps) ? p.dps : ok(p.dividends_paid) && doc.sh[i] ? Math.abs(p.dividends_paid) / doc.sh[i] : null; });
    doc.assets = col(function (p) { return n0(p.total_assets); });
    doc.ca = col(function (p) { return n0(p.current_assets); });
    doc.cl = col(function (p) { return n0(p.current_liabilities); });
    doc.eq = col(function (p) { return n0(p.equity); });
    doc.ltd = col(function (p) { return n0(p.long_term_debt); });
    doc.std = col(function () { return null; });
    doc.cash = col(function (p) { return n0(p.cash); });
    doc.ppe = col(function (p) { return n0(p.ppe_net); });
    doc.gw = col(function (p) { return n0(p.goodwill); });
    doc.intang = col(function (p) { return n0(p.intangibles); });
    doc.sbc = col(function (p) { return ok(p.sbc) ? Math.abs(p.sbc) : null; });
    return doc;
  }

  SA.search = async function (q) {
    var list;
    try {
      var tk = await qlGet("tickers");
      list = (tk.tickers || []).filter(function (x) { return x.primary !== false; }).map(function (x) { return [SA.normTicker(x.symbol), String(x.name || "")]; });
    } catch (e) { list = await getJSON("data/tickers.json"); }
    var s = String(q || "").trim().toLowerCase(), out = [];
    if (!s) return out;
    for (var i = 0; i < list.length && out.length < 8; i++) {
      if (list[i][0].toLowerCase().indexOf(s) === 0 || list[i][1].toLowerCase().indexOf(s) >= 0) out.push(list[i]);
    }
    return out;
  };

  /* ---------- shared maths ---------- */
  function check(label, hint, value, pass, shown) {
    return { label: label, hint: hint, pass: ok(value) ? !!pass : null, shown: ok(value) ? shown : "n/a" };
  }
  /* a track-record test: shown as background, never counted in the verdict */
  function record(label, hint, value, pass, shown) {
    var c = check(label, hint, value, pass, shown); c.info = true; return c;
  }
  function tally(checks) {
    var p = 0, c = 0;
    checks.forEach(function (x) { if (!x.info && x.pass != null) { c++; if (x.pass) p++; } });
    return { passed: p, counted: c };
  }
  /* yearly growth rate of EPS over up to `span` years (at least 3), needs positive start and end */
  function epsGrowth(co, span) {
    var e1 = co.v("eps");
    for (var s = Math.min(span, co.n - 1); s >= 3; s--) {
      var e0 = co.v("eps", s);
      if (e0 > 0 && e1 > 0) return { rate: Math.pow(e1 / e0, 1 / s) - 1, span: s };
    }
    return null;
  }
  function avg(a) {
    var v = a.filter(ok);
    return v.length ? v.reduce(function (x, y) { return x + y; }, 0) / v.length : null;
  }
  /* ten years of cash growing at g, then a perpetuity growing at t, discounted at d */
  function dcf(cash, g, d, t) {
    if (!(cash > 0) || !(d > t)) return null;
    var pv = 0, cf = cash;
    for (var y = 1; y <= 10; y++) { cf *= 1 + g; pv += cf / Math.pow(1 + d, y); }
    var term = cf * (1 + t) / (d - t) / Math.pow(1 + d, 10);
    return { stage: pv, terminal: term, total: pv + term };
  }
  SA.dcf = dcf;
  function na(stamp, summary) {
    return { state: "na", stamp: stamp, summary: summary, kpis: [], checks: [], work: "", notes: [] };
  }
  function needPrice(ctx) {
    return ctx.price ? null : na("Price needed", "There is no market price on file for this share. Type today's price in the price box to run this method.");
  }

  /* ---------- 1. Buffett: owner earnings, intrinsic value, margin of safety ---------- */
  function buffett(ctx, p) {
    var co = ctx.co, miss = needPrice(ctx);
    if (miss) return miss;
    var ni = co.v("ni"), da = co.v("da"), capex = avg(co.tail("capex", 3)), sh = ctx.sh, cfo = co.v("cfo");
    var gr = epsGrowth(co, 5);
    var gDef = gr ? Math.max(0, Math.min(10, Math.round(gr.rate * 200) / 2)) : 4;
    p = p || {};
    var g = (ok(p.g) ? p.g : gDef) / 100, t = (ok(p.t) ? p.t : 2.5) / 100, d = (ok(p.d) ? p.d : 10) / 100, mos = (ok(p.mos) ? p.mos : 30) / 100;
    var t10 = ok(ctx.t10) ? ctx.t10 : 0.045;
    var inputs = [
      { id: "g", label: "Growth, years 1 to 10 (%)", value: g * 100, step: 0.5 },
      { id: "t", label: "Growth after year 10 (%)", value: t * 100, step: 0.5 },
      { id: "d", label: "Discount rate (%)", value: d * 100, step: 0.5 },
      { id: "mos", label: "Margin of safety you require (%)", value: mos * 100, step: 5 }
    ];
    if (ni == null || !sh) return na("Figures missing", "The filings on record lack net income or a share count, so owner earnings cannot be worked out.");
    /* owner earnings; when depreciation is missing from the data, cash from operations stands in for net income plus non-cash charges */
    var viaCash = da == null && cfo != null, caveat = "";
    var oe = viaCash ? cfo - (capex || 0) : ni + (da || 0) - (capex || 0);
    if (viaCash) caveat = " Depreciation is not in the data for this company, so owner earnings are taken as cash from operations less capital spending.";
    else if (da == null) caveat = " Depreciation is not in the data for this company, so owner earnings and the value built on them are understated.";
    if (capex == null) caveat += " Capital spending is not in the data, so owner earnings are overstated.";
    var ev = dcf(oe, g, d, t), iv = ev ? ev.total / sh : null, buy = iv != null ? iv * (1 - mos) : null;
    var actual = iv != null ? (iv - ctx.price) / iv : null;
    var eq = co.v("eq"), rev = co.v("rev"), ltd = co.v("ltd");
    var roe = eq > 0 ? ni / eq : null, margin = rev > 0 ? ni / rev : null;
    var payoff = ni > 0 ? (ltd || 0) / ni : null, capI = ni > 0 && capex != null ? capex / ni : null;
    var oey = ctx.mcap ? oe / ctx.mcap : null;
    var checks = [
      check("Return on equity of 15% or more", "Profit earned on shareholders' money", roe, roe >= 0.15, pct(roe)),
      check("Net margin of 10% or more", "A sign of pricing power", margin, margin >= 0.10, pct(margin)),
      check("Debt repayable in 4 years of profit", "Long-term debt divided by net income", payoff, payoff <= 4, num(payoff) + " yrs"),
      check("Capital spending under half of profit", "Light reinvestment needs", capI, capI <= 0.5, pct(capI, 0)),
      check("Owner earnings yield beats Treasuries", "Owner earnings over market value, against the 10-year yield of " + pct(t10), oey, oey >= t10, pct(oey)),
      record("Earnings per share grew over " + (gr ? gr.span : 5) + " years", "Yearly rate of growth; sets the default growth assumption", gr ? gr.rate : null, gr && gr.rate > 0, gr ? pct(gr.rate) + " a yr" : "")
    ];
    var q = tally(checks), quality = q.counted >= 4 && q.passed >= Math.ceil(q.counted * 0.8);
    /* 4 of the 5 current-year tests must pass */
    var state, stamp, summary;
    if (oe <= 0) { state = "bad"; stamp = "Nothing to value"; summary = "Owner earnings are negative: the business spends more cash than it earns. Buffett's method has no value to put on it."; }
    else if (iv == null) { state = "na"; stamp = "Check assumptions"; summary = "The discount rate must be higher than the growth rate after year 10."; }
    else if (quality && ctx.price <= buy) { state = "good"; stamp = "Passes the screen"; summary = "The business passes " + q.passed + " of " + q.counted + " quality tests and trades " + pct(actual, 0) + " below an estimated intrinsic value of " + money(iv) + " a share, more than the " + pct(mos, 0) + " margin of safety required."; }
    else if (quality && ctx.price <= iv) { state = "bad"; stamp = "Thin margin"; summary = "A quality business (" + q.passed + " of " + q.counted + " tests) priced " + pct(actual, 0) + " below an estimated value of " + money(iv) + ". That is short of the " + pct(mos, 0) + " margin of safety; the buy-below price is " + money(buy) + "."; }
    else if (quality) { state = "bad"; stamp = "Good business, full price"; summary = "It passes " + q.passed + " of " + q.counted + " quality tests, but the price is " + pct(ctx.price / iv - 1, 0) + " above an estimated intrinsic value of " + money(iv) + ". On these assumptions it would need to fall to " + money(buy) + "."; }
    else if (ctx.price <= buy) { state = "bad"; stamp = "Cheap, weak quality"; summary = "The price is below the buy level of " + money(buy) + ", but the business passes only " + q.passed + " of " + q.counted + " quality tests. Buffett puts business quality before a low price."; }
    else { state = "bad"; stamp = "Does not pass"; summary = "It passes " + q.passed + " of " + q.counted + " quality tests and trades " + (ctx.price > iv ? pct(ctx.price / iv - 1, 0) + " above" : pct(actual, 0) + " below") + " an estimated intrinsic value of " + money(iv) + "."; }

    summary += caveat;
    var work = viaCash ? [pad("Cash from operations", big(cfo)), pad("- Capital spending (3-yr avg)", big(capex)), pad("= Owner earnings", big(oe))]
      : [pad("Net income", big(ni)), pad("+ Depreciation, amortization", big(da)), pad("- Capital spending (3-yr avg)", big(capex)), pad("= Owner earnings", big(oe))];
    if (ev) work.push("", pad("Years 1-10, discounted", big(ev.stage)), pad("+ After year 10", big(ev.terminal)), pad("= Value of the business", big(ev.total)), pad("/ Shares", (sh / 1e6).toLocaleString("en-US", { maximumFractionDigits: 0 }) + "M"), pad("= Intrinsic value per share", money(iv)), pad("x (1 - " + pct(mos, 0) + " safety)", money(buy)));
    var table = null;
    if (ev) {
      var gs = [g - 0.02, g, g + 0.02], ds = [d - 0.02, d, d + 0.02];
      table = {
        caption: "How much the answer moves",
        head: ["Discount \\ Growth"].concat(gs.map(function (x) { return pct(x); })),
        rows: ds.map(function (dd) {
          return [pct(dd)].concat(gs.map(function (gg) {
            var e = dcf(oe, gg, dd, t), v = e ? e.total / sh : null;
            return { text: money(v), tone: v != null && v >= ctx.price ? "good" : "" };
          }));
        }),
        note: "Intrinsic value per share at other growth and discount rates. Green cells sit above today's price. If only the optimistic corner is green, the case rests on the assumptions."
      };
    }
    return {
      state: state, stamp: stamp, summary: summary, inputs: inputs, checks: checks, work: work.join("\n"), table: table,
      bars: iv != null ? [["Price today", ctx.price, ""], ["Intrinsic value", iv, "iv"], ["Buy below", buy, "buy"]] : null,
      kpis: [{ label: "Owner earnings", value: big(oe) }, { label: "Margin of safety", value: actual == null ? "n/a" : pct(actual, 0), tone: actual == null ? "" : actual >= mos ? "good" : "bad" }, { label: "Quality tests", value: q.passed + " of " + q.counted }],
      notes: [
        ["Owner earnings", "In Berkshire Hathaway's 1986 shareholder letter, Buffett defined them as reported earnings, plus depreciation, amortization and other non-cash charges, minus the average yearly capital spending the business needs to hold its position. He calls that last figure a guess. This page subtracts the 3-year average of all capital spending, which understates owner earnings for a company investing heavily in growth."],
        ["Intrinsic value", "Buffett describes it as the cash a business can pay out over its remaining life, discounted to today. Here that is ten years of growing owner earnings plus a terminal value, divided by the share count. He has never published a spreadsheet version; the two-stage model and the 10% default rate are common practice among his followers."],
        ["Margin of safety", "Buy only when the price sits well below your estimate, to cover the errors in it. 25% to 50% is the usual range."],
        ["Quality tests", "Rules of thumb drawn from his letters and from books about his method. They screen; they do not judge management or the durability of a competitive advantage, which he weighs first."]
      ]
    };
  }

  /* ---------- 2. Graham: the defensive investor's seven tests ---------- */
  function graham(ctx) {
    var co = ctx.co, miss = needPrice(ctx);
    if (miss) return miss;
    var eps = co.v("eps"), sh = ctx.sh, eq = co.v("eq"), rev = co.v("rev");
    var ca = co.v("ca"), cl = co.v("cl"), ltd = co.v("ltd") || 0;
    if (eps == null || !sh) return na("Figures missing", "The filings on record lack earnings per share, so Graham's tests cannot be run.");
    var span = Math.min(10, co.n), e10 = co.tail("eps", span), d10 = co.tail("dps", span);
    var epsKnown = e10.filter(ok), lossYears = epsKnown.filter(function (x) { return x <= 0; }).length;
    var divKnown = d10.filter(ok), paidYears = d10.filter(function (x) { return x > 0; }).length;
    var cr = ca != null && cl > 0 ? ca / cl : null, nca = ca != null && cl != null ? ca - cl : null;
    var e3 = avg(co.tail("eps", 3)), first3 = span >= 8 ? avg(e10.slice(0, 3)) : null, last3 = span >= 8 ? avg(e10.slice(-3)) : null;
    var growth = first3 > 0 && last3 != null ? last3 / first3 - 1 : null;
    /* Graham's book value leaves out goodwill and other intangibles */
    var tangible = eq != null ? eq - (co.v("gw") || 0) - (co.v("intang") || 0) : null;
    var bvps = tangible != null ? tangible / sh : null, pb = bvps > 0 ? ctx.price / bvps : null;
    var pe = eps > 0 ? ctx.price / eps : null, product = pe != null && pb != null ? pe * pb : null;
    var gnum = eps > 0 && bvps > 0 ? Math.sqrt(22.5 * eps * bvps) : null;
    var checks = [
      check("Adequate size: sales of $2 billion or more", "Graham asked for $100 million in 1973 dollars", rev, rev >= 2e9, big(rev)),
      check("Strong finances: current ratio of 2 or more", "Current assets divided by current liabilities", cr, cr >= 2, num(cr, 2)),
      check("Long-term debt no larger than working capital", "Working capital of " + big(nca), nca, ltd <= nca, big(ltd)),
      check("Price no more than 15 times earnings", "Earnings per share of " + money(eps), pe, pe <= 15, num(pe) + "x"),
      check("P/E times price-to-tangible-book of 22.5 or less", "P/E " + num(pe) + " times P/B " + num(pb, 2), product, product <= 22.5, num(product)),
      record("No loss in the last " + span + " years", "Graham asked for 10 years of positive earnings", epsKnown.length >= 5 ? lossYears : null, lossYears === 0, lossYears + " loss yrs"),
      record("Dividend paid in every one of " + span + " years", "Graham asked for 20 years; filings here go back about 10", divKnown.length >= 5 ? paidYears : null, paidYears >= span, paidYears + " of " + span),
      record("Earnings per share up a third in 10 years", "Three-year average at the end against the start", growth, growth >= 1 / 3, pct(growth, 0))
    ];
    var q = tally(checks), priceOk = checks[4].pass === true, others = q.counted - q.passed - (checks[4].pass === false ? 1 : 0);
    var state, stamp, summary;
    if (eps <= 0) { state = "bad"; stamp = "Does not pass"; summary = "The company lost money in its latest year, so it fails Graham's earnings tests and has no Graham number."; }
    else if (priceOk && others <= 1) { state = "good"; stamp = "Defensive buy"; summary = "It passes " + q.passed + " of " + q.counted + " of Graham's current tests, and at " + money(ctx.price) + " it trades below its Graham number of " + money(gnum) + "."; }
    else if (priceOk) { state = "bad"; stamp = "Cheap, not defensive"; summary = "The price of " + money(ctx.price) + " is under the Graham number of " + money(gnum) + ", but it passes only " + q.passed + " of " + q.counted + " tests. Graham wanted size, strong finances and a long record as well as a low price."; }
    else { state = "bad"; stamp = "Too expensive"; summary = "It passes " + q.passed + " of " + q.counted + " tests. " + (gnum ? "At " + money(ctx.price) + " it trades above its Graham number of " + money(gnum) + ", the most a defensive investor should pay." : "Tangible book value is negative (goodwill and intangibles exceed equity), so no Graham number can be worked out and the price test fails."); }
    return {
      state: state, stamp: stamp, summary: summary, checks: checks,
      bars: gnum ? [["Price today", ctx.price, ""], ["Graham number", gnum, "iv"]] : null,
      kpis: [{ label: "Graham number", value: money(gnum) }, { label: "P/E x tangible P/B", value: num(product), tone: product == null ? "" : product <= 22.5 ? "good" : "bad" }, { label: "Tests passed", value: q.passed + " of " + q.counted }],
      work: [pad("Earnings per share", money(eps)), pad("Equity", big(eq)), pad("- Goodwill and intangibles", big((co.v("gw") || 0) + (co.v("intang") || 0))), pad("= Tangible book value", big(tangible)), pad("Tangible book per share", money(bvps)), pad("22.5 x EPS x tangible book", num(22.5 * eps * (bvps || 0), 1)), pad("Square root = Graham number", money(gnum)), "", pad("Price today", money(ctx.price))].join("\n"),
      notes: [
        ["The defensive investor", "In chapter 14 of The Intelligent Investor, Benjamin Graham set seven tests for investors who want safety with little effort: adequate size, strong financial condition, earnings stability, a dividend record, earnings growth, a moderate price-to-earnings ratio and a moderate price-to-book ratio."],
        ["Graham number", "Graham allowed a P/E of up to 15 and a price-to-book of up to 1.5, or any mix whose product stays under 22.5. The square root of 22.5 times earnings per share times book value per share is the highest price that meets it. Book value here is tangible: equity less goodwill and other intangible assets, as Graham counted it. Where the data lacks an intangibles figure, only goodwill is taken off."],
        ["Adjustments", "The size test is scaled from his $100 million to about $2 billion for inflation. The verdict here rests on today's figures: size, financial strength and the two price tests. His three long-record tests (ten years without a loss, an unbroken dividend, earnings growth over a decade) are shown as track record and not counted. Most modern companies fail the price-to-book test because buybacks and intangible assets shrink book value."]
      ]
    };
  }

  /* ---------- 3. Lynch: price against growth ---------- */
  function lynch(ctx) {
    var co = ctx.co, miss = needPrice(ctx);
    if (miss) return miss;
    var eps = co.v("eps"), dps = co.v("dps") || 0, eq = co.v("eq"), ltd = co.v("ltd") || 0;
    if (eps == null) return na("Figures missing", "The filings on record lack earnings per share, so the PEG ratio cannot be worked out.");
    var gr = epsGrowth(co, 5), pe = eps > 0 ? ctx.price / eps : null;
    var gPct = gr ? gr.rate * 100 : null, yPct = dps / ctx.price * 100;
    var peg = pe != null && gPct > 0 ? pe / gPct : null;
    var lyn = pe != null && gPct != null && gPct + yPct > 0 ? (gPct + yPct) / pe : null;
    var de = eq > 0 ? ltd / eq : null;
    var checks = [
      check("PEG of 1 or less", "P/E divided by the yearly growth rate of earnings", peg, peg <= 1, num(peg, 2)),
      check("Growth plus dividend yield is 1.5 times the P/E", "Lynch: under 1 is poor, 1.5 is fine, 2 or more is what you want", lyn, lyn >= 1.5, num(lyn, 2)),
      check("Long-term debt under a third of equity", "His normal balance sheet: 75% equity, 25% debt", de, de <= 1 / 3, pct(de, 0)),
      record("Earnings grew 10% to 30% a year over " + (gr ? gr.span : 5) + " years", "Fast enough to matter, slow enough to last", gPct, gPct >= 10 && gPct <= 30, gr ? pct(gr.rate) : "")
    ];
    var state, stamp, summary, span = gr ? gr.span : 5;
    if (eps <= 0) { state = "bad"; stamp = "No earnings"; summary = "The company lost money in its latest year, so it has no P/E and no PEG. Lynch's ratio only works for profitable, growing companies."; }
    else if (!gr || gr.rate <= 0) { state = "bad"; stamp = "No growth"; summary = "Earnings per share " + (gr ? "shrank " + pct(-gr.rate) + " a year over " + span + " years" : "have no positive starting point to measure growth from") + ". With a P/E of " + num(pe) + " and nothing growing, the PEG ratio fails."; }
    else if (peg <= 1 && gPct > 30) { state = "warn"; stamp = "Cheap only if growth lasts"; summary = "A P/E of " + num(pe) + " against earnings growth of " + pct(gr.rate) + " a year gives a PEG of " + num(peg, 2) + ", well under Lynch's mark of 1. But the ratio assumes that growth continues, and growth above 30% a year rarely lasts. If growth fell to 30%, the PEG would be " + num(pe / 30, 2) + "; at 15% it would be " + num(pe / 15, 2) + ". Treat this as neither a clear buy nor a clear pass."; }
    else if (peg <= 1) { state = "good"; stamp = "Growth at a fair price"; summary = "A P/E of " + num(pe) + " against earnings growth of " + pct(gr.rate) + " a year gives a PEG of " + num(peg, 2) + ". Lynch looked for 1 or less: you pay no more than the growth rate."; }
    else { state = "bad"; stamp = peg <= 2 ? "Fully priced" : "Expensive for its growth"; summary = "A P/E of " + num(pe) + " against earnings growth of " + pct(gr.rate) + " a year gives a PEG of " + num(peg, 2) + (peg <= 2 ? ". That is above Lynch's mark of 1, so the growth is already in the price." : ". Lynch treated 2 or more as paying far too much for the growth on offer."); }
    return {
      state: state, stamp: stamp, summary: summary, checks: checks,
      kpis: [{ label: "PEG ratio", value: num(peg, 2), tone: peg == null ? "" : state === "warn" ? "warn" : peg <= 1 ? "good" : "bad" }, { label: "P/E", value: num(pe) }, { label: "Growth, " + span + " yrs", value: gr ? pct(gr.rate) : "n/a" }],
      work: [pad("Price today", money(ctx.price)), pad("/ Earnings per share", money(eps)), pad("= P/E", num(pe)), "", pad("EPS " + span + " years earlier", money(co.v("eps", span))), pad("Growth a year", gr ? pct(gr.rate) : "n/a"), pad("P/E / growth = PEG", num(peg, 2)), "", pad("Dividend yield", pct(yPct / 100)), pad("(Growth + yield) / P/E", num(lyn, 2))].join("\n"),
      notes: [
        ["PEG ratio", "In One Up on Wall Street, Peter Lynch wrote that the P/E of a fairly priced company equals its growth rate. A P/E of half the growth rate is very attractive; a P/E of twice the growth rate is very negative."],
        ["Dividend-adjusted ratio", "He also added the dividend yield to the growth rate and divided by the P/E: less than 1 is poor, 1.5 is acceptable, 2 or better is what he was looking for."],
        ["Limits", "Growth here is the past rate of earnings per share from annual filings, and the P/E uses the latest full fiscal year. Lynch cared about growth still to come, which no filing can show, and he judged a stock differently depending on whether it was a slow grower, a stalwart, a fast grower, a cyclical or a turnaround."]
      ]
    };
  }

  /* ---------- 4. Greenblatt: the magic formula ---------- */
  function greenblatt(ctx) {
    var co = ctx.co, miss = needPrice(ctx);
    if (miss) return miss;
    if (/financ|utilit|real estate/i.test(co.sector)) return na("Does not apply", "Greenblatt leaves financial companies and utilities out of the magic formula, because their debt and capital work differently. " + co.name + " is classed as " + co.sector + ".");
    var ebit = co.v("ebit"), cash = co.v("cash") || 0, std = co.v("std") || 0, ltd = co.v("ltd") || 0;
    var ca = co.v("ca"), cl = co.v("cl"), ppe = co.v("ppe") || 0;
    if (ebit == null || ca == null || cl == null || !ctx.mcap) return na("Figures missing", "The filings on record lack operating profit or working capital, so the two magic formula ratios cannot be worked out.");
    var ev = ctx.mcap + ltd + std - cash, nwc = Math.max(0, (ca - cash) - (cl - std)), capital = nwc + ppe;
    var ey = ev > 0 ? ebit / ev : null, roc = capital > 0 ? ebit / capital : null;
    var m = ctx.magic, top = m ? m.rank / m.n : null;
    var checks = [
      check("Earnings yield of 10% or more", "Operating profit divided by enterprise value", ey, ey >= 0.10, pct(ey)),
      check("Return on capital of 25% or more", "Operating profit over working capital plus fixed assets", roc, roc >= 0.25, pct(roc, 0))
    ];
    if (m) {
      checks.push(check("Earnings yield rank in the top third", "Rank among " + m.n.toLocaleString("en-US") + " companies", m.ey, m.ey <= m.n / 3, "#" + m.ey.toLocaleString("en-US")));
      checks.push(check("Return on capital rank in the top third", "Rank among " + m.n.toLocaleString("en-US") + " companies", m.roc, m.roc <= m.n / 3, "#" + m.roc.toLocaleString("en-US")));
      checks.push(check("Combined rank in the top 10%", "Greenblatt buys from the 20 to 30 best-ranked", m.rank, top <= 0.10, "#" + m.rank.toLocaleString("en-US")));
    }
    var state, stamp, summary;
    if (ebit <= 0) { state = "bad"; stamp = "No operating profit"; summary = "The company made an operating loss in its latest year, so it has no earnings yield and no return on capital to rank."; }
    else if (m) {
      var where = "It ranks #" + m.rank.toLocaleString("en-US") + " of " + m.n.toLocaleString("en-US") + " companies when earnings yield (" + pct(ey) + ") and return on capital (" + pct(roc, 0) + ") are combined";
      if (top <= 0.10) { state = "good"; stamp = m.rank <= 30 ? "Top 30 pick" : "Top-ranked"; summary = where + ", inside the best 10%. The formula looks for exactly this pairing: a good business at a cheap price."; }
      else { state = "bad"; stamp = "Outside the top ranks"; summary = where + ". " + (m.roc <= m.n / 3 && m.ey > m.n / 3 ? "The business earns high returns, but the price is not cheap enough." : m.ey <= m.n / 3 && m.roc > m.n / 3 ? "The price is cheap, but the business does not earn high returns on its capital." : "It is neither cheap enough nor profitable enough to rank near the top."); }
    } else {
      var good = ey >= 0.10 && roc >= 0.25;
      state = good ? "good" : "bad"; stamp = good ? "Cheap and good" : "Does not pass";
      summary = "Earnings yield is " + pct(ey) + " and return on capital is " + pct(roc, 0) + ". " + (ctx.magicLoaded ? "The company is not in the ranked list (it needs a market value over $100 million and a listed price), so this verdict uses fixed marks of 10% and 25% instead of a rank." : "Ranks are not available, so this verdict uses fixed marks of 10% and 25%.");
    }
    return {
      state: state, stamp: stamp, summary: summary, checks: checks,
      kpis: [{ label: "Earnings yield", value: pct(ey) }, { label: "Return on capital", value: pct(roc, 0) }, { label: "Combined rank", value: m ? "#" + m.rank.toLocaleString("en-US") : "n/a", tone: m ? (top <= 0.10 ? "good" : "bad") : "" }],
      work: [pad("Operating profit (EBIT)", big(ebit)), "", pad("Market value", big(ctx.mcap)), pad("+ Debt", big(ltd + std)), pad("- Cash", big(cash)), pad("= Enterprise value", big(ev)), pad("EBIT / enterprise value", pct(ey)), "", pad("Net working capital", big(nwc)), pad("+ Net fixed assets", big(ppe)), pad("= Capital employed", big(capital)), pad("EBIT / capital", pct(roc, 0))].join("\n"),
      notes: [
        ["The magic formula", "In The Little Book That Beats the Market, Joel Greenblatt ranks companies twice: by earnings yield (operating profit over enterprise value), which finds cheap ones, and by return on capital (operating profit over net working capital plus net fixed assets), which finds good ones. He adds the two ranks and buys 20 to 30 of the best, holding each about a year."],
        ["How the rank is built here", "Every US-listed company in the data with a market value above $100 million is ranked, leaving out financials, utilities and real estate. Ranks are rebuilt each trading day from the last price and the latest annual report."],
        ["Limits", "Greenblatt uses the last twelve months of operating profit; this page uses the latest full fiscal year. Working capital here strips out cash and short-term debt, a common simplification of his adjustment for excess cash."]
      ]
    };
  }

  /* ---------- 5. Piotroski: nine points of financial strength ---------- */
  function piotroski(ctx) {
    var co = ctx.co;
    if (co.n < 2) return na("Figures missing", "The F-score compares the latest year with the one before, and only one year is on record.");
    function g(k, b) { return co.v(k, b); }
    var a0 = g("assets", 0), a1 = g("assets", 1), a2 = g("assets", 2) || a1;
    var ni0 = g("ni", 0), ni1 = g("ni", 1), cfo = g("cfo", 0);
    if (ni0 == null || a0 == null || a1 == null) return na("Figures missing", "The filings on record lack net income or total assets for the last two years, so the F-score cannot be worked out.");
    var roa0 = ni0 / a1, roa1 = ni1 != null && a2 ? ni1 / a2 : null;
    var lev0 = (g("ltd", 0) || 0) / ((a0 + a1) / 2), lev1 = a2 ? (g("ltd", 1) || 0) / ((a1 + a2) / 2) : null;
    var cr0 = g("cl", 0) > 0 && g("ca", 0) != null ? g("ca", 0) / g("cl", 0) : null, cr1 = g("cl", 1) > 0 && g("ca", 1) != null ? g("ca", 1) / g("cl", 1) : null;
    var sh0 = g("sh", 0), sh1 = g("sh", 1);
    var gm0 = g("gp", 0) != null && g("rev", 0) > 0 ? g("gp", 0) / g("rev", 0) : null, gm1 = g("gp", 1) != null && g("rev", 1) > 0 ? g("gp", 1) / g("rev", 1) : null;
    var at0 = g("rev", 0) != null ? g("rev", 0) / a1 : null, at1 = g("rev", 1) != null && a2 ? g("rev", 1) / a2 : null;
    function both(x, y) { return ok(x) && ok(y) ? x : null; }
    /* share counts derived from net income / EPS carry the rounding of EPS to a cent */
    var e0 = Math.abs(g("eps", 0) || 0), e1 = Math.abs(g("eps", 1) || 0);
    var shTol = 0.005 + (e0 ? 0.005 / e0 : 0) + (e1 ? 0.005 / e1 : 0);
    var y0 = co.year(0), y1 = co.year(1);
    var checks = [
      check("Profitable", "Net income over assets at the start of the year", roa0, roa0 > 0, pct(roa0)),
      check("Cash from operations is positive", "Cash the business itself brought in", cfo, cfo > 0, big(cfo)),
      check("Return on assets rose", pct(roa1) + " in " + y1, both(roa0, roa1), roa0 > roa1, pct(roa0)),
      check("Cash from operations exceeds net income", "Profit backed by cash, not accounting accruals", cfo, cfo > ni0, big(cfo - ni0)),
      check("Long-term debt fell against assets", pct(lev1) + " in " + y1, both(lev0, lev1), lev0 <= lev1 && (lev0 < lev1 || lev0 === 0), pct(lev0)),
      check("Current ratio rose", num(cr1, 2) + " in " + y1, both(cr0, cr1), cr0 > cr1, num(cr0, 2)),
      check("No new shares issued", "Diluted share count against " + y1, both(sh0, sh1), sh0 <= sh1 * (1 + shTol), sh1 ? pct(sh0 / sh1 - 1) : ""),
      check("Gross margin rose", pct(gm1) + " in " + y1, both(gm0, gm1), gm0 > gm1, pct(gm0)),
      check("Asset turnover rose", "Sales per dollar of assets, " + num(at1, 2) + " in " + y1, both(at0, at1), at0 > at1, num(at0, 2))
    ];
    var q = tally(checks), score = q.passed, scaled = q.counted ? score / q.counted * 9 : 0;
    if (q.counted < 6) return na("Figures missing", "Only " + q.counted + " of the nine F-score signals can be worked out from the filings on record.");
    var failed = checks.filter(function (x) { return x.pass === false; }).map(function (x) { return x.label.toLowerCase(); });
    var state = scaled >= 7 ? "good" : "bad";
    var stamp = scaled >= 7 ? "Financially strong" : scaled >= 4 ? "Middling strength" : "Financially weak";
    var summary = "It scores " + score + " of " + q.counted + " on Piotroski's signals for the " + co.period(0).replace("FY", "fiscal year") + ". " +
      (scaled >= 7 ? "Profit, cash flow, debt and efficiency are mostly moving the right way." + (failed.length ? " It misses on: " + failed.join("; ") + "." : "")
        : "It misses on: " + failed.slice(0, 4).join("; ") + (failed.length > 4 ? "; and " + (failed.length - 4) + " more" : "") + ".") +
      " The score measures the direction of the finances, not whether the share is cheap.";
    var bm = ctx.mcap && g("eq", 0) > 0 ? g("eq", 0) / ctx.mcap : null;
    return {
      state: state, stamp: stamp, summary: summary, checks: checks,
      kpis: [{ label: "F-score", value: score + " of " + q.counted, tone: state }, { label: "Return on assets", value: pct(roa0) }, { label: "Book-to-market", value: num(bm, 2) }],
      work: [pad("Profitability signals", checks.slice(0, 4).filter(function (x) { return x.pass; }).length + " of 4"), pad("Debt and liquidity signals", checks.slice(4, 7).filter(function (x) { return x.pass; }).length + " of 3"), pad("Efficiency signals", checks.slice(7).filter(function (x) { return x.pass; }).length + " of 2"), pad("= F-score", score + " of " + q.counted)].join("\n"),
      notes: [
        ["The F-score", "In his 2000 paper Value Investing: The Use of Historical Financial Statement Information to Separate Winners from Losers, accounting professor Joseph Piotroski scored companies one point for each of nine signals of improving profitability, leverage and liquidity, and operating efficiency."],
        ["How to read it", "He classed 8 or 9 as strong and 0 or 1 as weak. This page marks 7 or more as green. When a figure is missing from the filings, that signal is left out and the score is read against the signals that remain."],
        ["Limits", "Piotroski built the score to sort cheap stocks, those with a high book-to-market ratio, into likely winners and losers. On its own it says nothing about price, so read it next to a valuation method."]
      ]
    };
  }


  /* ---------- 6. Garcia: the owner's cash, three scenarios, brought to today ---------- */
  function garcia(ctx, p) {
    var co = ctx.co, miss = needPrice(ctx);
    if (miss) return miss;
    var cfo = co.v("cfo"), capex = co.v("capex"), sbc = co.v("sbc"), sh = ctx.sh;
    if (cfo == null || !sh) return na("Figures missing", "The filings on record lack cash from operations or a share count, so the owner's cash cannot be worked out.");
    var owner = cfo - (capex || 0) - (sbc || 0);
    var gr = epsGrowth(co, 5), past = gr ? gr.rate * 100 : null;
    function half(x) { return Math.round(x * 2) / 2; }
    /* scenario growth rates are this page's assumptions: his video shows 7% for Apple but not how he sets it */
    var baseDef = past != null ? half(Math.max(0, Math.min(10, past * 0.7))) : 3;
    var badDef = half(baseDef / 2), goodDef = past != null ? half(Math.max(baseDef + 1, Math.min(15, past))) : 6;
    p = p || {};
    var gBad = (ok(p.bad) ? p.bad : badDef) / 100, gBase = (ok(p.base) ? p.base : baseDef) / 100, gGood = (ok(p.good) ? p.good : goodDef) / 100;
    var req = (ok(p.req) ? p.req : 10) / 100, term = (ok(p.term) ? p.term : 2.5) / 100;
    var inputs = [
      { id: "bad", label: "Growth, bad case (% a year, 10 years)", value: gBad * 100, step: 0.5 },
      { id: "base", label: "Growth, base case (%)", value: gBase * 100, step: 0.5 },
      { id: "good", label: "Growth, good case (%)", value: gGood * 100, step: 0.5 },
      { id: "req", label: "Return you require (% a year)", value: req * 100, step: 0.5 },
      { id: "term", label: "Growth after year 10 (%)", value: term * 100, step: 0.5 }
    ];
    if (owner <= 0) return { state: "na", stamp: "Pass: I don't know", summary: "The business left its owners no cash over the last twelve months: cash from operations of " + big(cfo) + " less capital spending of " + big(capex) + " and share-based pay of " + big(sbc) + " comes to " + big(owner) + ". With nothing to project, the method says to pass.", kpis: [{ label: "Owner's cash", value: big(owner), tone: "bad" }], checks: [], work: "", inputs: inputs, notes: garciaNotes };
    function val(g, r) { var e = dcf(owner, g, r == null ? req : r, term); return e ? e.total / sh : null; }
    var vBad = val(gBad), vBase = val(gBase), vGood = val(gGood);
    if (vBase == null) return { state: "na", stamp: "Check assumptions", summary: "The required return must be higher than the growth rate after year 10.", kpis: [], checks: [], work: "", inputs: inputs, notes: garciaNotes };
    var boat = vBase * 0.65, e = dcf(owner, gBase, req, term), price = ctx.price;
    var checks = [
      check("Price at or below the base-case value", "What the business is worth if the base case happens", vBase, price <= vBase, money(vBase)),
      check("Price at or below the load-the-boat price", "65% of the base-case value", boat, price <= boat, money(boat)),
      check("Price at or below the bad-case value", "Worth it even if growth disappoints", vBad, price <= vBad, money(vBad)),
      record("Earnings per share growth over " + (gr ? gr.span : 5) + " years", "The base case assumes 70% of this, capped at 10%", gr ? gr.rate : null, gr && gr.rate > 0, gr ? pct(gr.rate) + " a yr" : "")
    ];
    var state, stamp, tail;
    if (price <= boat) { state = "good"; stamp = "Load the boat"; tail = "Today's " + money(price) + " is below even the load-the-boat price of " + money(boat) + "."; }
    else if (price <= vBase) { state = "good"; stamp = "Below value"; tail = "Today's " + money(price) + " is under that, though above the load-the-boat price of " + money(boat) + "."; }
    else if (price <= vGood) { state = "bad"; stamp = "Priced for the good case"; tail = "Today's " + money(price) + " is above that. It only pays off if the good case happens (" + money(vGood) + " at " + pct(gGood) + " growth)."; }
    else { state = "bad"; stamp = "Costs more than it is worth"; tail = "Today's " + money(price) + " is above even the good case of " + money(vGood) + " at " + pct(gGood) + " growth."; }
    var summary = "The business left its owners " + big(owner) + " over the last twelve months. Growing " + pct(gBase) + " a year for ten years and asking " + pct(req, 0) + " a year in return, it is worth " + big(e.total) + ", or " + money(vBase) + " a share. " + tail +
      (sbc == null ? " Share-based pay is not in the data for this company, so the owner's cash is overstated." : "") + (capex == null ? " Capital spending is not in the data, so the owner's cash is overstated." : "");
    return {
      state: state, stamp: stamp, summary: summary, inputs: inputs, checks: checks,
      bars: [["Price today", price, ""], ["Bad case", vBad, "buy"], ["Base case", vBase, "iv"], ["Good case", vGood, "iv"]],
      kpis: [{ label: "Owner's cash", value: big(owner) }, { label: "Worth, base case", value: money(vBase), tone: price <= vBase ? "good" : "bad" }, { label: "Load the boat at", value: money(boat) }],
      work: [pad("Cash from operations", big(cfo)), pad("- Capital spending", big(capex)), pad("- Share-based pay", big(sbc)), pad("= Owner's cash", big(owner)), "",
        pad("Years 1-10 at " + pct(gBase) + ", to today", big(e.stage)), pad("+ After year 10 at " + pct(term), big(e.terminal)), pad("= Worth today", big(e.total)), pad("/ Shares", (sh / 1e6).toLocaleString("en-US", { maximumFractionDigits: 0 }) + "M"), pad("= Worth per share", money(vBase)), pad("x 65% = load the boat", money(boat))].join("\n"),
      table: {
        caption: "The more you ask of it, the less you can pay",
        head: ["Return required", "Bad case", "Base case", "Good case"],
        rows: [0.06, 0.08, 0.10, 0.12, 0.15].filter(function (r) { return r > term; }).map(function (r) {
          return [pct(r, 0) + " a year"].concat([gBad, gBase, gGood].map(function (g) { var v = val(g, r); return { text: money(v), tone: v != null && v >= price ? "good" : "" }; }));
        }),
        note: "Value per share for each scenario at different required returns. Green cells sit above today's price."
      },
      notes: garciaNotes
    };
  }
  var garciaNotes = [
    ["Where it comes from", "Bernardo de Garcia, a Spanish financial adviser, shows this calculation in the free video linked from his YouTube channel (Bernardo de Garcia - Análisis de Mercados Globales). An asset is worth all the money it will generate, brought to today. You need three things: how much money arrives, when it arrives, and what return you ask for. For a business, the money is what it leaves its owner: cash from operations, less capital spending, less share-based pay."],
    ["His Apple example", "For the year to September 2026 he takes $145,097M of operating cash, less $9,041M of capital spending and $13,789M of share-based pay: $122,267M for the owners. Growing 7% a year for ten years, then 2.5%, and asking 10%, Apple is worth $2.3 trillion against a price of $5 trillion. This page reproduces that figure with the same inputs. In his bakery example a business worth 170,000 is one to load the boat on at 110,000, about 65% of its value; that ratio sets the load-the-boat price here."],
    ["What is assumed here", "His full method is a paid course and spreadsheet that this page has not seen. It lists three scenarios over ten years (bad, normal, good), one required return used every time, and a step for saying \"I don't know\" and passing. How he chooses each scenario's growth rate is not public, so the defaults here are this page's own: the base case is 70% of the last five years' earnings-per-share growth, capped at 10% (which gives his 7% for Apple); the bad case is half of that; the good case is the past rate, capped at 15%. Change them in the assumptions box. The verdict is green when the price is at or below the base-case value."]
  ];

  SA.methods = [
    { id: "buffett", name: "Buffett", title: "Buffett owner earnings", blurb: "Intrinsic value and margin of safety", run: buffett },
    { id: "garcia", name: "Garcia", title: "Garcia owner's cash", blurb: "Three scenarios, brought to today", run: garcia },
    { id: "piotroski", name: "Piotroski", title: "Piotroski F-score", blurb: "Nine signals of financial strength", run: piotroski },
    { id: "greenblatt", name: "Greenblatt", title: "Greenblatt magic formula", blurb: "Cheap and good, ranked", run: greenblatt },
    { id: "graham", name: "Graham", title: "Graham defensive investor", blurb: "Seven tests and the Graham number", run: graham },
    { id: "lynch", name: "Lynch", title: "Lynch PEG ratio", blurb: "Price against earnings growth", run: lynch }
  ];
  SA.methods.forEach(function (m) {
    var inner = m.run;
    m.run = function (ctx, params) {
      if (ctx.stale) return na("Figures too old", "The latest figures on record end " + (ctx.co.fy[ctx.co.n - 1] || "at an unknown date") + ". A verdict on today's price needs figures from this year or last year, so this method is not run.");
      return inner(ctx, params);
    };
  });
  SA.method = function (id) { return SA.methods.filter(function (m) { return m.id === id; })[0] || null; };

  root.SA = SA;
  if (typeof module !== "undefined") module.exports = SA;
})(typeof window !== "undefined" ? window : globalThis);
