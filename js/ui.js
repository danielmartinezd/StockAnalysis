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
