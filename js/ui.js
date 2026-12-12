/* Small DOM helpers shared by the overview and the report page. All text goes in through textContent. */
(function (root) {
  "use strict";
  var UI = {};
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  UI.el = el;

  UI.kpis = function (list) {
    var box = el("div", "kpis");
    (list || []).forEach(function (k) {
      var d = el("div");
      d.appendChild(el("span", "eyebrow", k.label));
      d.appendChild(el("span", "num" + (k.tone ? " " + k.tone : ""), k.value));
      box.appendChild(d);
    });
    return box;
  };

  /* notes under the company header; a note marked warn stands out */
  UI.notes = function (node, ctx) {
    node.textContent = "";
    ctx.notes.forEach(function (n) {
      var warn = n && n.warn, text = typeof n === "string" ? n : n.text;
      node.appendChild(el("p", warn ? "warn" : null, text));
    });
  };

  /* one line saying where the figures and the price came from */
  UI.sourceLine = function (ctx) {
    var co = ctx.co, fig, price;
    if (ctx.source === "local") fig = "Figures straight from the SEC, fetched just now.";
    else if (ctx.source === "quotelinks") fig = "Figures fetched just now" + (co.filed ? " (latest report filed " + co.filed + ")" : "") + ".";
    else if (ctx.source === "fmp") fig = "Backup figures from Financial Modeling Prep, full fiscal years.";
    else fig = "NOT UP TO DATE: figures from the stored SEC copy.";
    if (!ctx.price) price = "No market price on file for this share. Type one in the price box and analyse again.";
    else if (ctx.priceIsOverride) price = "Using your price of " + SA.fmt.money(ctx.price) + ".";
    else if (ctx.priceLive) price = "Price is live from Finnhub" + (ctx.priceTime ? " (" + ctx.priceTime + ")" : "") + ".";
    else price = "Price is the close of " + (ctx.asOf || "an unknown date") + (ctx.priceOld ? ", or up to two days older for this share" : "") + "." +
      (ctx.why && ctx.why.finnhub ? " The live price failed (" + (ctx.why.finnhub === "finnhub_key" ? "Finnhub rejected the key" : ctx.why.finnhub === "finnhub_limit" ? "Finnhub limit reached" : "Finnhub has no quote for it") + ")." : "");
    return { text: fig + " " + price, bad: ctx.source === "sec" || !ctx.price };
  };

  /* ---------- freshness: is anything behind a verdict older than the last trading day? ---------- */
  function iso(d) { return d.toISOString().slice(0, 10); }
  /* the most recent weekday on or before yesterday: a price from that day or later counts as current */
  function lastTradingDay() {
    var d = new Date(); d.setUTCDate(d.getUTCDate() - 1);
    while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() - 1);
    return iso(d);
  }
  function nice(dateStr) {
    var d = new Date(dateStr + "T12:00:00Z");
    return isNaN(d) ? dateStr : d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  }
  /* reasons the calculations are not up to date; empty when everything is current */
  UI.staleReasons = function (ctx) {
    var out = [], co = ctx.co, need = lastTradingDay();
    if (ctx.source === "sec") out.push("Company figures come from the stored SEC copy, not a live source. It holds full fiscal years (latest: " + co.period(0) + ") and misses everything filed since it was built.");
    else if (ctx.source === "fmp") out.push("Company figures come from the backup source and are full fiscal years (latest: " + co.period(0) + "), not the last twelve months. Recent quarters are not counted.");
    var end = co.fy[co.n - 1];
    if (end && ctx.source !== "sec" && ctx.source !== "fmp") {
      var age = Math.round((Date.now() - new Date(end + "T12:00:00Z").getTime()) / 864e5);
      if (age > 150) out.push("The latest figures on record end on " + nice(end) + ", " + age + " days ago. Newer quarterly reports are missing from the data.");
    }
    if (ctx.price && !ctx.priceIsOverride) {
      var day = ctx.priceLive ? String(ctx.priceTime || "").slice(0, 10) : ctx.asOf;
      if (ctx.priceOld) out.push("The price for this share could not be refreshed in the last build and may be several days old.");
      else if (!day) out.push("The date of the price is unknown.");
      else if (day < need) out.push("The price is from " + nice(day) + ". The last trading day was " + nice(need) + ".");
    }
    return out;
  };
  UI.banner = function (node, ctx) {
    var why = ctx ? UI.staleReasons(ctx) : [];
    node.textContent = ""; node.hidden = !why.length;
    if (!why.length) return;
    node.appendChild(el("strong", null, "Not up to date"));
    node.appendChild(el("span", null, "The calculations below use data that is not current:"));
    var ul = el("ul"); why.forEach(function (w) { ul.appendChild(el("li", null, w)); }); node.appendChild(ul);
  };

  UI.reportUrl = function (methodId, ticker, priceOverride) {
    var u = "report.html?m=" + encodeURIComponent(methodId) + "&t=" + encodeURIComponent(ticker);
    if (priceOverride) u += "&p=" + encodeURIComponent(priceOverride);
    return u;
  };

  UI.companyFacts = function (ctx) {
    var f = el("div", "facts"), co = ctx.co;
    function add(label, value) { var s = el("span", null, label + " "); s.appendChild(el("b", null, value)); f.appendChild(s); }
    add("Price", ctx.price ? SA.fmt.money(ctx.price) + (ctx.priceIsOverride ? " (yours)" : "") : "none on file");
    add("Market value", SA.fmt.big(ctx.mcap));
    add("Figures", co.period(0));
    if (co.sector) add("Sector", co.sector);
    return f;
  };

  var aboutCache = null;
  /* a short plain-language line on what the company does, from data/about.json (written by hand) */
  UI.about = async function (ctx) {
    if (!aboutCache) { try { aboutCache = await SA.getJSON("data/about.json"); } catch (e) { aboutCache = {}; } }
    var t = String(ctx.t || "").toUpperCase(), txt = aboutCache[t];
    if (txt) return { text: txt, written: true };
    var ind = ctx.co && (ctx.co.industry || ctx.co.sector);
    return { text: ind ? "No written description is on file for this company. The SEC classes it as: " + String(ind).toLowerCase() + "." : "", written: false };
  };

  UI.footer = async function (node) {
    node.textContent = "";
    var line = "Company figures are fetched when you click, from the Quotelinks SEC Fundamentals API (rebuilt nightly from SEC EDGAR filings), with Financial Modeling Prep and a stored SEC copy as backups.";
    try {
      var s = await SA.getJSON("data/status.json");
      line += " Stored closing prices are from Nasdaq for " + (s.pricesAsOf || "an unknown date") + "; a Finnhub key gives live prices.";
    } catch (e) { line += " No prices are on file yet."; }
    node.appendChild(el("span", null, line));
    node.appendChild(el("span", null, "For personal use. This is a calculator, not investment advice."));
  };

  root.UI = UI;
})(window);
