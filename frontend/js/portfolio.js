// Reusable portfolio panel: holdings, Individual Trade Performance (FIFO lots), transactions, trade ticket.
// Mounted for the personal portfolio (My Portfolio) and for each competition portfolio (Trading Arena).
const Portfolio = (() => {
  let uid = 0;
  const maxAge = () => window.MP_MAX_QUOTE_AGE || 30;
  const perf = l => (l.lot_status === "CLOSED" ? l.realized_pl : l.unrealized_pl);
  const perfPct = l => (l.lot_status === "CLOSED" ? l.realized_return_pct : l.return_pct);

  function panel(acct, opts = {}) {
    const id = "pf" + ++uid;
    const st = { summary: null, lots: null, tx: null, tab: opts.initialTab || "holdings", open: new Set(), loading: true,
      f: { q: "", pl: "all", status: "all", from: "", to: "", sort: "new" } };
    const kpis = h("div", { class: "kpis pfk" });
    const body = h("div", { class: "pfbody" });
    const refreshBtn = h("button", { class: "ghost", onclick: () => refresh() }, "↻ Refresh");
    const tradeBtn = h("button", { class: "btn", onclick: () => openTicket() }, "Buy / Sell");
    const tb = tabs([["holdings", "Holdings"], ["lots", "Individual Trade Performance"], ["tx", "Transactions"]],
      k => { st.tab = k; draw(); }, st.tab);
    const root = h("div", { class: "pf" }, kpis,
      h("div", { class: "card" }, h("div", { class: "bar" }, tb, h("div", { class: "ctl" }, refreshBtn, tradeBtn)), body));

    async function refresh() {
      st.loading = !st.summary;
      if (st.loading) draw();
      const [s, l, t] = await Promise.allSettled([Api.summary(acct), Api.lots(acct), Api.transactions(acct)]);
      st.error = [s, l, t].find(r => r.status === "rejected");
      st.error = st.error && st.error.reason;
      if (s.status === "fulfilled") st.summary = s.value;
      if (l.status === "fulfilled") st.lots = l.value;
      if (t.status === "fulfilled") st.tx = t.value;
      st.loading = false;
      drawKpis(); draw();
      opts.onData && opts.onData(st);
    }

    function drawKpis() {
      const s = st.summary;
      if (!s) { kpis.replaceChildren(); return; }
      const items = [
        ["Cash available", inr(s.cash_balance), ""],
        ["Holdings value", inr(s.market_value), `${s.holdings.length} stock${s.holdings.length === 1 ? "" : "s"}`],
        ["Total value", inr(s.total_value), "cash + holdings"],
        ["Unrealized P/L", money(s.unrealized_pl), s.invested ? pctTxt(s.unrealized_pl / s.invested * 100) + " on cost" : "", tone(s.unrealized_pl)],
        ["Realized P/L", money(s.realized_pl), "from FIFO-matched sells", tone(s.realized_pl)],
        ...(opts.extraKpis ? opts.extraKpis(s) : []),
      ];
      kpis.replaceChildren(...items.map(([l, v, sub, t]) => h("div", { class: "kpi" }, h("span", {}, l), h("b", { class: t || "" }, v), sub && h("small", {}, sub))));
    }

    function draw() {
      if (st.loading) { body.replaceChildren(h("div", { class: "sk" }), h("div", { class: "sk" })); return; }
      const err = st.error && h("div", { class: "inlinebanner" }, "Some data could not be loaded: " + st.error.message);
      const view = st.tab === "holdings" ? drawHoldings() : st.tab === "lots" ? drawLots() : drawTx();
      body.replaceChildren(...[err, view].filter(Boolean));
      if (st.tab === "holdings") drawCharts();
    }

    // ------------------------------------------------------------ holdings
    function drawHoldings() {
      const s = st.summary;
      if (!s) return emptyState("Portfolio unavailable", "");
      if (!s.holdings.length) return emptyState("No holdings yet", `You have ${inr(s.cash_balance)} of virtual cash to invest.`,
        h("button", { class: "btn", onclick: () => openTicket() }, "Make your first trade"));
      const stale = s.valuation_has_stale_prices && h("div", { class: "inlinebanner warn" },
        "Some holdings use a price older than " + maxAge() + " minutes. Values marked ⚠ may be out of date.");
      const rows = s.holdings.map(x => h("tr", {},
        h("td", {}, h("b", {}, x.company_name), h("div", { class: "sub tk" }, x.ticker)),
        h("td", { class: "r" }, num(x.quantity)),
        h("td", { class: "r" }, inr(x.average_buy_price)),
        h("td", { class: "r" }, inr(x.latest_price), x.price_stale ? h("span", { class: "stale", title: "Price last updated " + dt(x.price_time) }, " ⚠") : null),
        h("td", { class: "r" }, inr(x.invested)),
        h("td", { class: "r" }, inr(x.market_value)),
        h("td", { class: "r " + tone(x.unrealized_pl) }, money(x.unrealized_pl)),
        h("td", { class: "r " + tone(x.return_pct) }, pctTxt(x.return_pct)),
        h("td", { class: "r" }, x.weight_pct == null ? "—" : x.weight_pct.toFixed(1) + "%"),
        h("td", { class: "acts" },
          h("button", { class: "mini up", onclick: () => openTicket({ company_id: x.company_id, side: "BUY" }) }, "Buy"),
          h("button", { class: "mini dn", onclick: () => openTicket({ company_id: x.company_id, side: "SELL" }) }, "Sell"),
          h("button", { class: "mini", onclick: () => { st.f.q = x.ticker; tb.pick("lots"); } }, "Lots"))));
      return h("div", {}, stale,
        h("div", { class: "scroll" }, h("table", { class: "tbl" },
          h("thead", {}, h("tr", {}, ["Company", "Qty", "Avg cost", "Latest", "Invested", "Value", "Unrealized P/L", "Return", "Weight", ""]
            .map((t, i) => h("th", { class: i && i < 9 ? "r" : "" }, t)))),
          h("tbody", {}, rows))),
        h("div", { class: "two" },
          h("div", {}, h("h3", {}, "Allocation"), h("div", { class: "cv sm" }, h("canvas", { id: id + "-alloc" }))),
          h("div", {}, h("h3", {}, "Unrealized P/L by stock"), h("div", { class: "cv sm" }, h("canvas", { id: id + "-pl" })))));
    }
    function drawCharts() {
      const s = st.summary;
      if (!s || !s.holdings.length) return;
      const hs = s.holdings.filter(x => x.market_value != null);
      const cash = Number(s.cash_balance);
      Charts.alloc(id + "-alloc", [...hs.map(x => x.ticker), "Cash"], [...hs.map(x => x.market_value), cash]);
      Charts.plBar(id + "-pl", hs.map(x => x.ticker), hs.map(x => x.unrealized_pl));
    }

    // ------------------------------------------------- individual trade performance
    function filteredLots() {
      const f = st.f, q = f.q.trim().toLowerCase();
      const from = f.from ? new Date(f.from + "T00:00:00") : null, to = f.to ? new Date(f.to + "T23:59:59") : null;
      let r = (st.lots ? st.lots.lots : []).filter(l => {
        if (q && !l.company_name.toLowerCase().includes(q) && !l.ticker.toLowerCase().includes(q)) return false;
        if (f.status !== "all" && l.lot_status !== f.status) return false;
        const p = perf(l);
        if (f.pl === "profit" && !(p > 0)) return false;
        if (f.pl === "loss" && !(p < 0)) return false;
        const d = new Date(l.purchase_timestamp);
        if (from && d < from) return false;
        if (to && d > to) return false;
        return true;
      });
      const by = { new: (a, b) => new Date(b.purchase_timestamp) - new Date(a.purchase_timestamp),
        old: (a, b) => new Date(a.purchase_timestamp) - new Date(b.purchase_timestamp),
        best: (a, b) => (perfPct(b) ?? -1e9) - (perfPct(a) ?? -1e9),
        worst: (a, b) => (perfPct(a) ?? 1e9) - (perfPct(b) ?? 1e9) }[f.sort];
      return r.sort(by);
    }

    function drawLots() {
      if (!st.lots) return emptyState("Trades unavailable", "");
      const s = st.lots.summary, f = st.f;
      const card = (label, value, sub, t, click) => h(click ? "button" : "div", { class: "scard " + (t || ""), onclick: click }, h("span", {}, label), h("b", {}, value), sub && h("small", {}, sub));
      const best = s.best_trade, worst = s.worst_trade;
      const cards = h("div", { class: "scards" },
        card("Open trades", num(s.open_trades), `${num(s.closed_trades)} closed · ${num(s.total_lots)} total`),
        card("Profitable", num(s.profitable_trades), "open trades in profit", "up", () => setF({ pl: "profit", status: "all" })),
        card("Loss-making", num(s.loss_making_trades), "open trades at a loss", "dn", () => setF({ pl: "loss", status: "all" })),
        card("Best performer", best ? pctTxt(best.return_pct) : "—", best ? `${best.ticker} · trade #${best.lot_id}` : "no open trades", best && tone(best.return_pct), best && (() => openLot(best.lot_id))),
        card("Worst performer", worst ? pctTxt(worst.return_pct) : "—", worst ? `${worst.ticker} · trade #${worst.lot_id}` : "no open trades", worst && tone(worst.return_pct), worst && (() => openLot(worst.lot_id))),
        card("Total realized P/L", money(s.total_realized_pl), "locked in by sells", tone(s.total_realized_pl)),
        card("Total unrealized P/L", money(s.total_unrealized_pl), "on shares still held", tone(s.total_unrealized_pl)));

      const search = h("input", { type: "search", placeholder: "Search company or ticker", value: f.q, "aria-label": "Search trades",
        oninput: e => { f.q = e.target.value; drawTable(); } });
      const chips = (key, defs) => h("div", { class: "chips", role: "group" }, defs.map(([v, l]) =>
        h("button", { class: "chip" + (f[key] === v ? " on" : ""), "aria-pressed": f[key] === v, onclick: () => setF({ [key]: v }) }, l)));
      const sort = h("select", { "aria-label": "Sort trades", onchange: e => { f.sort = e.target.value; drawTable(); } },
        [["new", "Newest purchase first"], ["old", "Oldest purchase first"], ["best", "Highest return first"], ["worst", "Lowest return first"]]
          .map(([v, l]) => h("option", { value: v }, l)));
      sort.value = f.sort;
      const from = h("input", { type: "date", value: f.from, "aria-label": "Purchased from", onchange: e => { f.from = e.target.value; drawTable(); } });
      const to = h("input", { type: "date", value: f.to, "aria-label": "Purchased to", onchange: e => { f.to = e.target.value; drawTable(); } });
      const filters = h("div", { class: "filters" },
        search,
        chips("pl", [["all", "All"], ["profit", "Profitable"], ["loss", "Loss-making"]]),
        chips("status", [["all", "Any status"], ["OPEN", "Open"], ["PARTIALLY_SOLD", "Partially sold"], ["CLOSED", "Closed"]]),
        h("label", { class: "inl" }, "From", from), h("label", { class: "inl" }, "To", to), sort,
        h("button", { class: "linkbtn", onclick: () => setF({ q: "", pl: "all", status: "all", from: "", to: "", sort: "new" }) }, "Reset"));
      const tableBox = h("div", { class: "scroll" });
      const count = h("p", { class: "note" });
      const stale = s.has_stale_prices && h("div", { class: "inlinebanner warn" }, "Some open trades are valued with a price older than " + maxAge() + " minutes (marked ⚠).");

      function drawTable() {
        const rows = filteredLots();
        count.textContent = `${rows.length} of ${st.lots.lots.length} purchase lots · FIFO: sells use your oldest shares first.`;
        if (!st.lots.lots.length) { tableBox.replaceChildren(emptyState("No trades yet", "Every purchase you make will appear here as its own lot.")); return; }
        if (!rows.length) { tableBox.replaceChildren(emptyState("No trades match these filters", "")); return; }
        const head = ["", "Trade", "Company", "Purchased", "Shares left / bought", "Buy price", "Latest price", "Current value", "P/L", "Return", "Status"];
        tableBox.replaceChildren(h("table", { class: "tbl lots" },
          h("thead", {}, h("tr", {}, head.map((t, i) => h("th", { class: i >= 4 && i <= 9 ? "r" : "" }, t)))),
          h("tbody", {}, rows.flatMap(lotRows))));
      }
      function setF(patch) { Object.assign(f, patch); draw(); }
      drawTable();
      return h("div", {}, cards, stale, filters, count, tableBox);
    }

    function lotRows(l) {
      const p = perf(l), pp = perfPct(l), closed = l.lot_status === "CLOSED", isOpen = st.open.has(l.lot_id);
      const bar = pp == null ? null : h("i", { class: "rbar " + tone(pp), style: `width:${Math.min(Math.abs(pp) * 6, 60)}px` });
      const tr = h("tr", { class: "lot t-" + (closed ? "closed" : tone(p) || "flat") + (isOpen ? " open" : ""), tabindex: 0,
        "aria-expanded": isOpen, onclick: () => toggle(l.lot_id), onkeydown: e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(l.lot_id); } } },
        h("td", { class: "caret" }, isOpen ? "▾" : "▸"),
        h("td", { class: "mono" }, "#" + l.trade_id),
        h("td", {}, h("b", {}, l.company_name), h("div", { class: "sub tk" }, l.ticker)),
        h("td", {}, dateOnly(l.purchase_timestamp), h("div", { class: "sub" }, timeOnly(l.purchase_timestamp))),
        h("td", { class: "r" }, h("b", {}, num(l.remaining_quantity)), h("span", { class: "sub" }, " / " + num(l.original_quantity))),
        h("td", { class: "r" }, inr(l.purchase_price), h("div", { class: "sub" }, inr(l.original_amount) + " total")),
        h("td", { class: "r" }, closed ? "—" : inr(l.latest_price), !closed && l.price_stale ? h("span", { class: "stale", title: "Price last updated " + dt(l.price_time) }, " ⚠") : null),
        h("td", { class: "r" }, closed ? "—" : inr(l.current_value), !closed && h("div", { class: "sub" }, "cost " + inr(l.remaining_cost))),
        h("td", { class: "r " + tone(p) }, money(p), h("div", { class: "sub" }, closed ? "realized" : l.realized_pl ? `unrealized · ${money(l.realized_pl)} realized` : "unrealized")),
        h("td", { class: "r " + tone(pp) }, h("span", { class: "rcell" }, bar, pctTxt(pp))),
        h("td", {}, statusPill(l.lot_status)));
      if (!isOpen) return [tr];
      const cell = h("td", { colspan: 11 }, h("div", { class: "sk" }));
      loadDetail(l.lot_id, cell);
      return [tr, h("tr", { class: "lotdetail" }, cell)];
    }
    function toggle(lotId) { st.open.has(lotId) ? st.open.delete(lotId) : st.open.add(lotId); draw(); }
    function openLot(lotId) {
      const l = st.lots.lots.find(x => x.lot_id === lotId);
      Object.assign(st.f, { q: l ? l.ticker : "", pl: "all", status: "all", from: "", to: "" });
      st.open.add(lotId); draw();
      setTimeout(() => { const r = body.querySelector("tr.lot.open"); r && r.scrollIntoView({ block: "center", behavior: "smooth" }); });
    }

    async function loadDetail(lotId, cell) {
      let d;
      try { d = await Api.lot(acct, lotId); } catch (e) { cell.replaceChildren(h("p", { class: "formerr" }, e.message)); return; }
      const kv = (pairs) => h("dl", { class: "kv" }, pairs.flatMap(([k, v, c]) => [h("dt", {}, k), h("dd", { class: c || "" }, v)]));
      const closed = d.lot_status === "CLOSED";
      const allocs = d.sale_allocations.length
        ? h("table", { class: "tbl compact" }, h("thead", {}, h("tr", {}, ["Sell #", "Sold on", "Shares", "Sell price", "Cost basis", "Proceeds", "Realized P/L"].map((t, i) => h("th", { class: i > 1 ? "r" : "" }, t)))),
          h("tbody", {}, d.sale_allocations.map(a => h("tr", {}, h("td", { class: "mono" }, "#" + a.sell_transaction_id), h("td", {}, dt(a.sold_at)),
            h("td", { class: "r" }, num(a.quantity)), h("td", { class: "r" }, inr(a.sell_price)), h("td", { class: "r" }, inr(a.cost_basis)),
            h("td", { class: "r" }, inr(a.proceeds)), h("td", { class: "r " + tone(a.realized_pl) }, money(a.realized_pl))))))
        : h("p", { class: "note" }, "No shares from this lot have been sold yet.");
      const wrap = h("div", { class: "lotwrap" });
      const sc = cell.closest(".scroll");
      if (sc) wrap.style.width = Math.max(sc.clientWidth - 36, 260) + "px";  // keep the panel inside the visible scroll area
      cell.replaceChildren(wrap);
      wrap.append(h("div", { class: "lotgrid" },
        h("section", {}, h("h4", {}, "Purchase"), kv([["Trade ID", "#" + d.trade_id], ["Buy transaction", d.buy_transaction_id ? "#" + d.buy_transaction_id : "Opening balance (backfill)"],
          ["Date & time", dt(d.purchase_timestamp)], ["Quantity", num(d.original_quantity)], ["Price per share", inr(d.purchase_price)], ["Total paid", inr(d.original_amount)]])),
        h("section", {}, h("h4", {}, "Current performance"), closed ? h("p", { class: "note" }, "All shares from this lot have been sold. See realized result.") :
          kv([["Remaining shares", `${num(d.remaining_quantity)} of ${num(d.original_quantity)}`], ["Remaining cost", inr(d.remaining_cost)],
            ["Latest price", inr(d.latest_price) + (d.price_stale ? " ⚠ stale" : ""), d.price_stale ? "stale" : ""], ["Price time", dt(d.price_time)],
            ["Current value", inr(d.current_value)], ["Unrealized P/L", money(d.unrealized_pl), tone(d.unrealized_pl)], ["Return", pctTxt(d.return_pct), tone(d.return_pct)]])),
        h("section", {}, h("h4", {}, "Realized (sold shares)"), kv([["Shares sold", num(d.sold_quantity)], ["Realized P/L", money(d.realized_pl), tone(d.realized_pl)],
          ["Realized return", pctTxt(d.realized_return_pct), tone(d.realized_return_pct)]]),
          !closed && h("button", { class: "mini dn", onclick: e => { e.stopPropagation(); openTicket({ company_id: d.company_id, side: "SELL" }); } }, `Sell ${d.ticker}…`))),
        h("h4", {}, "Sale allocations (FIFO)"), allocs);
    }

    // ------------------------------------------------------------ transactions
    function drawTx() {
      const tx = st.tx || [];
      if (!tx.length) return emptyState("No transactions yet", "Buys and sells will be listed here.");
      return h("div", { class: "scroll" }, h("table", { class: "tbl" },
        h("thead", {}, h("tr", {}, ["#", "Date & time", "Type", "Company", "Qty", "Price", "Total", "Realized P/L"].map((t, i) => h("th", { class: i >= 4 ? "r" : "" }, t)))),
        h("tbody", {}, tx.map(t => h("tr", {},
          h("td", { class: "mono" }, "#" + t.transaction_id), h("td", {}, dt(t.transaction_time)),
          h("td", {}, pill(t.transaction_type === "BUY" ? "Buy" : "Sell", t.transaction_type === "BUY" ? "st-buy" : "st-sell")),
          h("td", {}, h("b", {}, t.ticker), " ", h("span", { class: "sub" }, t.company_name)),
          h("td", { class: "r" }, num(t.quantity)), h("td", { class: "r" }, inr(t.price_per_share)), h("td", { class: "r" }, inr(t.total_amount)),
          h("td", { class: "r " + tone(t.realized_pl) }, t.transaction_type === "SELL" ? money(t.realized_pl) : "—"))))));
    }

    // ------------------------------------------------------------ trade ticket
    async function openTicket(pre = {}) {
      const blocked = opts.tradeBlocked && opts.tradeBlocked();
      if (blocked) { toast(blocked, "warn"); return; }
      try { S.quotes = await Api.quotes(); } catch { /* keep cached quotes */ }
      let side = pre.side || "BUY", company = null, quote = null;
      const sideBtns = ["BUY", "SELL"].map(sd => h("button", { type: "button", class: "seg " + sd.toLowerCase(), onclick: () => { side = sd; update(); } }, sd === "BUY" ? "Buy" : "Sell"));
      const qty = h("input", { type: "number", min: 1, step: 1, value: pre.quantity || 1, inputmode: "numeric", "aria-label": "Quantity", oninput: () => update() });
      const picker = companyPicker({ value: pre.company_id, onPick: (c, q) => { company = c; quote = q; update(); } });
      const info = h("div", { class: "ticketinfo" });
      const fifo = h("div", { class: "fifo" });
      const err = formError();
      const submit = h("button", { class: "btn", type: "submit" }, "Place order");
      if (pre.company_id) { company = picker.get(); quote = S.quotes.find(q => String(q.company_id) === String(pre.company_id)); }

      function update() {
        sideBtns.forEach(b => b.classList.toggle("on", b.textContent.toUpperCase() === side));
        const n = Math.floor(Number(qty.value));
        const held = company && st.summary ? (st.summary.holdings.find(x => x.company_id === company.company_id) || {}).quantity || 0 : 0;
        const cash = st.summary ? Number(st.summary.cash_balance) : null;
        info.replaceChildren(); fifo.replaceChildren(); showErr(err, null);
        if (!company) { info.append(h("p", { class: "note" }, "Pick a company to see its latest stored price.")); submit.disabled = true; return; }
        const price = quote && quote.current_price != null ? Number(quote.current_price) : null;
        const ageMin = quote && quote.last_updated ? (Date.now() - new Date(quote.last_updated)) / 60000 : null;
        const stale = ageMin == null || ageMin > maxAge();
        const est = price != null && n > 0 ? price * n : null;
        info.append(h("dl", { class: "kv" },
          h("dt", {}, "Latest price"), h("dd", {}, inr(price)),
          h("dt", {}, "Price time"), h("dd", { class: stale ? "stale" : "" }, quote ? `${dt(quote.last_updated)} (${ago(quote.last_updated)})` : "No quote"),
          h("dt", {}, "Estimated total"), h("dd", {}, h("b", {}, inr(est))),
          h("dt", {}, side === "BUY" ? "Cash available" : "Shares held"), h("dd", {}, side === "BUY" ? inr(cash) : num(held))));
        if (stale) info.append(h("p", { class: "inlinebanner warn" }, `This price is older than ${maxAge()} minutes, so the server will refuse the order until the next market-data update.`));
        if (side === "BUY" && est != null && cash != null && est > cash) info.append(h("p", { class: "inlinebanner" }, "Not enough cash for this order."));
        if (side === "SELL") {
          if (n > held) info.append(h("p", { class: "inlinebanner" }, `You only hold ${held} share(s) of ${company.ticker}.`));
          const lots = (st.lots ? st.lots.lots : []).filter(l => l.company_id === company.company_id && l.remaining_quantity > 0)
            .sort((a, b) => new Date(a.purchase_timestamp) - new Date(b.purchase_timestamp) || a.lot_id - b.lot_id);
          let left = n > 0 ? n : 0;
          const used = [];
          for (const l of lots) { if (!left) break; const take = Math.min(left, l.remaining_quantity); used.push([l, take]); left -= take; }
          if (used.length && price != null) {
            fifo.append(h("h4", {}, "FIFO preview: these purchases will be sold"),
              h("ul", {}, used.map(([l, take]) => { const pl = (price - l.purchase_price) * take;
                return h("li", {}, h("span", {}, `Trade #${l.trade_id} · bought ${dateOnly(l.purchase_timestamp)} at ${inr(l.purchase_price)}`),
                  h("b", {}, `${take} sh`), h("em", { class: tone(pl) }, money(pl))); })),
              h("p", { class: "note" }, "Estimate at the current price. The final P/L uses the price at execution."));
          }
        }
        submit.disabled = !(n > 0 && price != null);
        submit.textContent = `${side === "BUY" ? "Buy" : "Sell"} ${n > 0 ? n : ""} ${company.ticker}`;
        submit.className = "btn " + (side === "BUY" ? "" : "danger");
      }

      const form = h("form", { class: "stack", onsubmit: async e => {
        e.preventDefault(); showErr(err, null);
        try {
          const r = await busy(submit, () => Api.trade(acct, company.company_id, side, Math.floor(Number(qty.value))));
          m.close();
          toast(side === "BUY" ? `Bought ${r.quantity} ${r.ticker} at ${inr(r.price_per_share)}` :
            `Sold ${r.quantity} ${r.ticker} at ${inr(r.price_per_share)} · realized ${money(r.realized_pl)}`, "ok");
          await refresh();
          opts.onTraded && opts.onTraded(r);
        } catch (ex) { showErr(err, ex); }
      } },
        opts.ticketNote && h("p", { class: "note" }, opts.ticketNote),
        h("div", { class: "segs", role: "group", "aria-label": "Order side" }, sideBtns),
        field("Company", picker), field("Quantity (shares)", qty), info, fifo, err,
        h("p", { class: "note" }, "Orders execute at the latest price stored by MarketPulse when you submit. Virtual money only."),
        h("div", { class: "mfoot" }, submit));
      const m = Modal.open(opts.ticketTitle || "Place a virtual trade", form);
      update();
    }

    refresh();
    return { el: root, refresh, openTicket, state: st, showTab: k => tb.pick(k) };
  }

  // -------- My Portfolio view
  let mounted = null;
  function view(sub) {
    const box = $("#pfRoot");
    if (!requireSignIn(box, "My Portfolio")) { mounted = null; return; }
    if (!mounted || mounted.user !== Auth.user.user_id) {
      const p = panel(Accounts.personal, { initialTab: sub === "trades" ? "lots" : "holdings" });
      mounted = { user: Auth.user.user_id, p };
      box.replaceChildren(p.el);
    } else {
      if (sub === "trades") mounted.p.showTab("lots");
      mounted.p.refresh();
    }
  }
  Auth.onChange(() => { mounted = null; if (S.view === "portfolio") view(); });
  return { panel, view };
})();
