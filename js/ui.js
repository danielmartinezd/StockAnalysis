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
    var line = "Annual figures are fetched when you click, from the Quotelinks SEC Fundamentals API, which is rebuilt nightly from SEC EDGAR filings.";
    try {
      var s = await SA.getJSON("data/status.json");
      line += " Prices are Nasdaq closing prices for " + (s.pricesAsOf || "an unknown date") + ", refreshed every weekday evening.";
    } catch (e) { line += " No prices are on file yet."; }
    node.appendChild(el("span", null, line));
    node.appendChild(el("span", null, "Verdicts use the last twelve months reported, up to the latest quarter. For personal use. This is a calculator, not investment advice."));
  };

  root.UI = UI;
})(window);
