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
    add("Latest annual report", "FY " + co.year(0));
    if (co.sector) add("Sector", co.sector);
    return f;
  };

  UI.footer = async function (node) {
    node.textContent = "";
    try {
      var s = await SA.getJSON("data/status.json");
      node.appendChild(el("span", null, "Prices from the Nasdaq screener, as of " + (s.pricesAsOf || "unknown") + ". Annual figures from SEC EDGAR filings, last refreshed " + (s.filingsAsOf || "unknown") + ". " + (s.companies || 0).toLocaleString("en-US") + " companies on file."));
    } catch (e) {
      node.appendChild(el("span", null, "No data has been built yet. Run scripts/build_data.py (see the README)."));
    }
    node.appendChild(el("span", null, "Figures come from the latest full fiscal year, not the last twelve months. This is a calculator, not investment advice."));
  };

  root.UI = UI;
})(window);
