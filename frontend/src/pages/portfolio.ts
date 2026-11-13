// Portfolio panel (holdings, Individual Trade Performance, transactions) + order ticket.
// Used for My Portfolio (personal account) and for every competition portfolio (Trading Arena).
import { api, PERSONAL, type AccountRef } from "../api";
import { config } from "../config";
import { $, h, mount, type Child } from "../lib/dom";
import { ago, dateOnly, dateTime, inr, money, num, pct, timeOnly, tone } from "../lib/format";
import { market } from "../state/market";
import { session } from "../state/session";
import { register } from "../router";
import { requireSignIn } from "../components/authUi";
import * as Charts from "../components/charts";
import { companyPicker } from "../components/companyPicker";
import { busy, chips, emptyState, errorBox, field, formError, openModal, pill, showError, skeleton, statusPill, tabs, toast } from "../components/ui";
import type { LotDetail, LotsResponse, Portfolio, PurchaseLot, Trade, TradePreview, TradeResult, TradeSide } from "../types/models";

type Tab = "holdings" | "lots" | "tx";
export type Kpi = [label: string, value: string, sub?: string, toneClass?: string];
export interface PanelOptions {
  account: AccountRef;
  /** Shown on the account strip and order ticket so users always know which money they're using. */
  accountLabel: string;
  initialTab?: Tab;
  tradeBlocked?: () => string | null;
  extraKpis?: (p: Portfolio) => Kpi[];
  onTraded?: (r: TradeResult) => void;
}
type Filters = { q: string; pl: "all" | "profit" | "loss"; status: "all" | PurchaseLot["lot_status"]; from: string; to: string; sort: "new" | "old" | "best" | "worst" };

const perf = (l: PurchaseLot) => (l.lot_status === "CLOSED" ? l.realized_pl : l.unrealized_pl);
const perfPct = (l: PurchaseLot) => (l.lot_status === "CLOSED" ? l.realized_return_pct : l.return_pct);
const staleMark = (time: string | null) => h("span", { class: "stale", title: "Price last updated " + dateTime(time) }, " ⚠");
let uid = 0;

export function portfolioPanel(opts: PanelOptions) {
  const id = "pf" + ++uid;
  const st = {
    summary: null as Portfolio | null, lots: null as LotsResponse | null, tx: null as Trade[] | null, error: null as Error | null,
    tab: opts.initialTab ?? ("holdings" as Tab), open: new Set<number>(), loading: true,
    f: { q: "", pl: "all", status: "all", from: "", to: "", sort: "new" } as Filters,
  };
  const personal = opts.account.kind === "personal";
  const kpis = h("div", { class: "kpis pfk" });
  const body = h("div", { class: "pfbody" });
  const tb = tabs<Tab>([["holdings", "Holdings"], ["lots", "Individual Trade Performance"], ["tx", "Transactions"]], k => { st.tab = k; draw(); }, st.tab);
  const strip = h("div", { class: "acctstrip " + (personal ? "personal" : "competition") },
    h("span", { class: "acctkind" }, personal ? "Personal account" : "Competition account"),
    h("b", {}, opts.accountLabel),
    h("span", { class: "sub" }, personal ? "Your own virtual cash and holdings. Competition trades never appear here." : "Separate cash and holdings for this competition only. Your personal portfolio is not affected."));
  const root = h("div", { class: "pf" }, strip, kpis,
    h("div", { class: "card" }, h("div", { class: "bar" }, tb, h("div", { class: "ctl" },
      h("button", { class: "ghost", onclick: () => void refresh() }, "↻ Refresh"),
      h("button", { class: "btn", onclick: () => void openTicket() }, "Buy / Sell"))), body));

  async function refresh() {
    if (!st.summary) { st.loading = true; draw(); }
    const [s, l, t] = await Promise.allSettled([api.portfolio(opts.account), api.lots(opts.account), api.transactions(opts.account)]);
    const failed = [s, l, t].find((r): r is PromiseRejectedResult => r.status === "rejected");
    st.error = failed ? (failed.reason as Error) : null;
    if (s.status === "fulfilled") st.summary = s.value;
    if (l.status === "fulfilled") st.lots = l.value;
    if (t.status === "fulfilled") st.tx = t.value;
    st.loading = false;
    drawKpis(); draw();
  }

  function drawKpis() {
    const s = st.summary;
    if (!s) { kpis.replaceChildren(); return; }
    const items: Kpi[] = [
      ["Total portfolio value", inr(s.total_value), "cash + holdings at latest prices"],
      ["Cash available", inr(s.cash_balance)],
      ["Holdings value", inr(s.market_value), `${s.holdings.length} stock${s.holdings.length === 1 ? "" : "s"}`],
      ["Unrealized P/L", money(s.unrealized_pl), s.invested ? pct((s.unrealized_pl / s.invested) * 100) + " on cost" : "on shares still held", tone(s.unrealized_pl)],
      ["Realized P/L", money(s.realized_pl), "from FIFO-matched sells", tone(s.realized_pl)],
      ...(opts.extraKpis?.(s) ?? []),
    ];
    const pl = s.unrealized_pl + s.realized_pl;
    mount(kpis, items.map(([l, v, sub, t], i) => i === 0
      ? h("div", { class: "kpi hero" }, h("span", {}, l), h("b", { class: "big" }, v),
          h("div", { class: "kpirow" }, h("span", { class: "delta " + tone(pl) }, money(pl)), h("small", {}, "total P/L (realized + unrealized)")), sub ? h("small", {}, sub) : null)
      : h("div", { class: "kpi" }, h("span", {}, l), h("b", { class: t || "" }, v), sub ? h("small", {}, sub) : null)));
  }

  function draw() {
    if (st.loading) { mount(body, skeleton(3)); return; }
    const err = st.error ? errorBox("Some portfolio data could not be loaded: " + st.error.message, () => void refresh()) : null;
    mount(body, err, st.tab === "holdings" ? drawHoldings() : st.tab === "lots" ? drawLots() : drawTx());
    if (st.tab === "holdings") drawCharts();
  }

  // ------------------------------------------------------------ holdings
  function drawHoldings(): Child {
    const s = st.summary;
    if (!s) return emptyState("Portfolio unavailable");
    if (!s.holdings.length) return emptyState("No holdings yet", `You have ${inr(s.cash_balance)} of virtual cash to invest.`,
      h("button", { class: "btn", onclick: () => void openTicket() }, "Make your first trade"));
    return h("div", {},
      s.valuation_has_stale_prices ? h("div", { class: "inlinebanner warn" }, `Some prices are older than ${config.maxQuoteAgeMinutes} minutes. Values marked ⚠ may be out of date.`) : null,
      h("div", { class: "scroll" }, h("table", { class: "tbl holdings" },
        h("thead", {}, h("tr", {}, ["Stock", "Qty", "Avg cost", "Latest", "Invested", "Value", "Unrealized P/L", "Weight", ""].map((t, i) => h("th", { class: i && i < 8 ? "r" : "", scope: "col" }, t)))),
        h("tbody", {}, s.holdings.map(x => h("tr", {},
          h("td", { class: "co" }, h("b", { class: "tk" }, x.ticker), h("div", { class: "sub ellip", title: x.company_name }, x.company_name)),
          h("td", { class: "r" }, num(x.quantity)),
          h("td", { class: "r" }, inr(x.average_buy_price)),
          h("td", { class: "r" }, inr(x.latest_price), x.price_stale ? staleMark(x.price_time) : null),
          h("td", { class: "r" }, inr(x.invested)),
          h("td", { class: "r" }, inr(x.market_value)),
          h("td", { class: "r " + tone(x.unrealized_pl) }, money(x.unrealized_pl), h("div", { class: "sub" }, pct(x.return_pct))),
          h("td", { class: "r" }, x.weight_pct == null ? "—" : x.weight_pct.toFixed(1) + "%"),
          h("td", { class: "acts" },
            h("button", { class: "mini up", onclick: () => void openTicket({ company_id: x.company_id, side: "BUY" }) }, "Buy"),
            h("button", { class: "mini dn", onclick: () => void openTicket({ company_id: x.company_id, side: "SELL" }) }, "Sell"),
            h("button", { class: "mini", onclick: () => { st.f.q = x.ticker; tb.pick("lots"); } }, "Lots"))))))),
      h("div", { class: "two" },
        h("div", {}, h("h3", {}, "Allocation"), h("div", { class: "cv sm" }, h("canvas", { id: id + "-alloc", role: "img", "aria-label": "Allocation by market value" }))),
        h("div", {}, h("h3", {}, "Unrealized P/L by stock"), h("div", { class: "cv sm" }, h("canvas", { id: id + "-pl", role: "img", "aria-label": "Unrealized profit or loss per stock" })))));
  }
  function drawCharts() {
    const s = st.summary;
    if (!s?.holdings.length) return;
    const hs = s.holdings.filter(x => x.market_value != null);
    Charts.allocation(id + "-alloc", [...hs.map(x => x.ticker), "Cash"], [...hs.map(x => x.market_value ?? 0), s.cash_balance]);
    Charts.plBars(id + "-pl", hs.map(x => x.ticker), hs.map(x => x.unrealized_pl ?? 0));
  }

  // ------------------------------------------------- individual trade performance
  function filteredLots(): PurchaseLot[] {
    const f = st.f, q = f.q.trim().toLowerCase();
    const from = f.from ? new Date(f.from + "T00:00:00") : null, to = f.to ? new Date(f.to + "T23:59:59") : null;
    const out = (st.lots?.lots ?? []).filter(l => {
      if (q && !l.company_name.toLowerCase().includes(q) && !l.ticker.toLowerCase().includes(q)) return false;
      if (f.status !== "all" && l.lot_status !== f.status) return false;
      const p = perf(l) ?? 0;
      if (f.pl === "profit" && !(p > 0)) return false;
      if (f.pl === "loss" && !(p < 0)) return false;
      const d = new Date(l.purchase_timestamp);
      return !(from && d < from) && !(to && d > to);
    });
    const cmp: Record<Filters["sort"], (a: PurchaseLot, b: PurchaseLot) => number> = {
      new: (a, b) => Date.parse(b.purchase_timestamp) - Date.parse(a.purchase_timestamp),
      old: (a, b) => Date.parse(a.purchase_timestamp) - Date.parse(b.purchase_timestamp),
      best: (a, b) => (perfPct(b) ?? -1e9) - (perfPct(a) ?? -1e9),
      worst: (a, b) => (perfPct(a) ?? 1e9) - (perfPct(b) ?? 1e9),
    };
    return out.sort(cmp[f.sort]);
  }

  function drawLots(): Child {
    if (!st.lots) return emptyState("Trades unavailable");
    const s = st.lots.summary, f = st.f;
    const setF = (patch: Partial<Filters>) => { Object.assign(f, patch); draw(); };
    const card = (label: string, value: string, sub: string, t = "", onclick?: () => void) =>
      h(onclick ? "button" : "div", { class: "scard " + t, onclick: onclick ?? null }, h("span", {}, label), h("b", {}, value), h("small", {}, sub));
    const best = s.best_trade, worst = s.worst_trade;
    const cards = h("div", { class: "scards" },
      card("Open trades", num(s.open_trades), `${num(s.closed_trades)} closed · ${num(s.total_lots)} total`),
      card("Profitable", num(s.profitable_trades), "open trades in profit", "up", () => setF({ pl: "profit", status: "all" })),
      card("Loss-making", num(s.loss_making_trades), "open trades at a loss", "dn", () => setF({ pl: "loss", status: "all" })),
      card("Best performer", best ? pct(best.return_pct) : "—", best ? `${best.ticker} · trade #${best.lot_id}` : "no open trades", best ? tone(best.return_pct) : "", best ? () => openLot(best.lot_id) : undefined),
      card("Worst performer", worst ? pct(worst.return_pct) : "—", worst ? `${worst.ticker} · trade #${worst.lot_id}` : "no open trades", worst ? tone(worst.return_pct) : "", worst ? () => openLot(worst.lot_id) : undefined),
      card("Total realized P/L", money(s.total_realized_pl), "locked in by sells", tone(s.total_realized_pl)),
      card("Total unrealized P/L", money(s.total_unrealized_pl), "on shares still held", tone(s.total_unrealized_pl)));
    const tableBox = h("div", { class: "scroll" });
    const count = h("p", { class: "note" });
    const sort = h("select", { "aria-label": "Sort trades", onchange: (e: Event) => { f.sort = (e.target as HTMLSelectElement).value as Filters["sort"]; drawTable(); } },
      ([["new", "Newest purchase first"], ["old", "Oldest purchase first"], ["best", "Highest return first"], ["worst", "Lowest return first"]] as const).map(([v, l]) => h("option", { value: v }, l)));
    sort.value = f.sort;
    const dateIn = (key: "from" | "to", label: string) => h("label", { class: "inl" }, label,
      h("input", { type: "date", value: f[key], onchange: (e: Event) => { f[key] = (e.target as HTMLInputElement).value; drawTable(); } }));
    const filters = h("div", { class: "filters" },
      h("input", { type: "search", placeholder: "Search company or ticker", value: f.q, "aria-label": "Search trades", oninput: (e: Event) => { f.q = (e.target as HTMLInputElement).value; drawTable(); } }),
      chips<Filters["pl"]>([["all", "All results"], ["profit", "Profitable"], ["loss", "Loss-making"]], f.pl, v => setF({ pl: v }), "Profit filter"),
      chips<Filters["status"]>([["all", "Any status"], ["OPEN", "Open"], ["PARTIALLY_SOLD", "Partially sold"], ["CLOSED", "Closed"]], f.status, v => setF({ status: v }), "Status filter"),
      h("div", { class: "daterange" }, dateIn("from", "From"), dateIn("to", "To")), sort,
      h("button", { class: "linkbtn", onclick: () => setF({ q: "", pl: "all", status: "all", from: "", to: "", sort: "new" }) }, "Reset"));

    function drawTable() {
      const rows = filteredLots();
      count.textContent = `${rows.length} of ${st.lots!.lots.length} purchases · FIFO: a sale always uses your oldest remaining shares first.`;
      if (!st.lots!.lots.length) { mount(tableBox, emptyState("No trades yet", "Every purchase you make appears here as its own trade.")); return; }
      if (!rows.length) { mount(tableBox, emptyState("No trades match these filters")); return; }
      mount(tableBox, h("table", { class: "tbl lots" },
        h("thead", {}, h("tr", {}, ["", "Trade", "Stock", "Purchased", "Shares left", "Buy price", "Current value", "P/L", "Return", "Status"]
          .map((t, i) => h("th", { scope: "col", class: i >= 4 && i <= 8 ? "r" : "" }, t)))),
        h("tbody", {}, rows.flatMap(lotRows))));
    }
    drawTable();
    return h("div", {}, cards, s.has_stale_prices ? h("div", { class: "inlinebanner warn" }, `Some open trades use a price older than ${config.maxQuoteAgeMinutes} minutes (marked ⚠).`) : null, filters, count, tableBox);
  }

  function lotRows(l: PurchaseLot): HTMLElement[] {
    const p = perf(l), pp = perfPct(l), closed = l.lot_status === "CLOSED", isOpen = st.open.has(l.lot_id);
    const toggle = () => { if (isOpen) st.open.delete(l.lot_id); else st.open.add(l.lot_id); draw(); };
    const tr = h("tr", { class: `lot t-${closed ? "closed" : tone(p) || "flat"}${isOpen ? " open" : ""}`, tabindex: 0, "aria-expanded": String(isOpen),
      onclick: toggle, onkeydown: (e: Event) => { const k = (e as KeyboardEvent).key; if (k === "Enter" || k === " ") { e.preventDefault(); toggle(); } } },
      h("td", { class: "caret", "aria-hidden": "true" }, isOpen ? "▾" : "▸"),
      h("td", { class: "mono" }, "#" + l.trade_id),
      h("td", { class: "co" }, h("b", { class: "tk" }, l.ticker), h("div", { class: "sub ellip", title: l.company_name }, l.company_name)),
      h("td", {}, dateOnly(l.purchase_timestamp), h("div", { class: "sub" }, timeOnly(l.purchase_timestamp))),
      h("td", { class: "r" }, h("b", {}, num(l.remaining_quantity)), h("span", { class: "sub" }, " / " + num(l.original_quantity))),
      h("td", { class: "r" }, inr(l.purchase_price), h("div", { class: "sub" }, inr(l.original_amount) + " total")),
      h("td", { class: "r" }, closed ? "—" : inr(l.current_value), !closed ? h("div", { class: "sub" }, `${num(l.remaining_quantity)} × ${inr(l.latest_price)}`, l.price_stale ? staleMark(l.price_time) : null) : null),
      h("td", { class: "r " + tone(p) }, money(p), h("div", { class: "sub" }, closed ? "realized" : l.realized_pl ? `unrealized · ${money(l.realized_pl)} realized` : "unrealized")),
      h("td", { class: "r " + tone(pp) }, h("span", { class: "rcell" }, pp == null ? null : h("i", { class: "rbar " + tone(pp), style: `width:${Math.min(Math.abs(pp) * 5, 32)}px` }), pct(pp))),
      h("td", {}, statusPill(l.lot_status)));
    if (!isOpen) return [tr];
    const cell = h("td", { colspan: 10 }, skeleton(1));
    void loadDetail(l.lot_id, cell);
    return [tr, h("tr", { class: "lotdetail" }, cell)];
  }
  function openLot(lotId: number) {
    const l = st.lots?.lots.find(x => x.lot_id === lotId);
    Object.assign(st.f, { q: l ? l.ticker : "", pl: "all", status: "all", from: "", to: "" });
    st.open.add(lotId); draw();
    setTimeout(() => body.querySelector("tr.lot.open")?.scrollIntoView({ block: "center" }));
  }

  async function loadDetail(lotId: number, cell: HTMLTableCellElement) {
    let d: LotDetail;
    try { d = await api.lot(opts.account, lotId); } catch (e) { mount(cell, errorBox((e as Error).message)); return; }
    const kv = (pairs: Array<[string, string, string?]>) => h("dl", { class: "kv" }, pairs.flatMap(([k, v, c]) => [h("dt", {}, k), h("dd", { class: c ?? "" }, v)]));
    const closed = d.lot_status === "CLOSED";
    const wrap = h("div", { class: "lotwrap" });
    const sc = cell.closest(".scroll");
    if (sc) wrap.style.width = Math.max(sc.clientWidth - 32, 240) + "px"; // keep the panel inside the visible scroll area
    mount(wrap,
      h("div", { class: "lotgrid" },
        h("section", {}, h("h4", {}, "Purchase"), kv([["Trade", "#" + d.trade_id], ["Buy transaction", d.buy_transaction_id ? "#" + d.buy_transaction_id : "Opening balance"],
          ["Date & time", dateTime(d.purchase_timestamp)], ["Quantity", num(d.original_quantity)], ["Price per share", inr(d.purchase_price)], ["Total paid", inr(d.original_amount)]])),
        h("section", {}, h("h4", {}, "Current performance"), closed ? h("p", { class: "note" }, "Every share from this purchase has been sold. See the realized result.") :
          kv([["Shares remaining", `${num(d.remaining_quantity)} of ${num(d.original_quantity)}`], ["Remaining cost", inr(d.remaining_cost)],
            ["Latest price", inr(d.latest_price) + (d.price_stale ? " (stale)" : ""), d.price_stale ? "stale" : ""], ["Price time", dateTime(d.price_time)],
            ["Current value", inr(d.current_value)], ["Unrealized P/L", money(d.unrealized_pl), tone(d.unrealized_pl)], ["Return", pct(d.return_pct), tone(d.return_pct)]])),
        h("section", {}, h("h4", {}, "Realized (shares sold)"), kv([["Shares sold", num(d.sold_quantity)], ["Realized P/L", money(d.realized_pl), tone(d.realized_pl)],
          ["Realized return", pct(d.realized_return_pct), tone(d.realized_return_pct)]]),
          !closed ? h("button", { class: "mini dn", onclick: (e: Event) => { e.stopPropagation(); void openTicket({ company_id: d.company_id, side: "SELL" }); } }, `Sell ${d.ticker}…`) : null)),
      h("h4", {}, "Sales that used this purchase (FIFO allocation)"),
      d.sale_allocations.length ? h("div", { class: "scroll inner" }, h("table", { class: "tbl compact" },
        h("thead", {}, h("tr", {}, ["Sell #", "Sold on", "Shares", "Sell price", "Cost basis", "Proceeds", "Realized P/L"].map((t, i) => h("th", { scope: "col", class: i > 1 ? "r" : "" }, t)))),
        h("tbody", {}, d.sale_allocations.map(a => h("tr", {}, h("td", { class: "mono" }, "#" + a.sell_transaction_id), h("td", {}, dateTime(a.sold_at)),
          h("td", { class: "r" }, num(a.quantity)), h("td", { class: "r" }, inr(a.sell_price)), h("td", { class: "r" }, inr(a.cost_basis)),
          h("td", { class: "r" }, inr(a.proceeds)), h("td", { class: "r " + tone(a.realized_pl) }, money(a.realized_pl)))))))
        : h("p", { class: "note" }, "No shares from this purchase have been sold yet."));
    mount(cell, wrap);
  }

  // ------------------------------------------------------------ transactions
  function drawTx(): Child {
    const tx = st.tx ?? [];
    if (!tx.length) return emptyState("No transactions yet", "Buys and sells will be listed here.");
    return h("div", { class: "scroll" }, h("table", { class: "tbl" },
      h("thead", {}, h("tr", {}, ["#", "Date & time", "Type", "Company", "Qty", "Price", "Total", "Realized P/L"].map((t, i) => h("th", { scope: "col", class: i >= 4 ? "r" : "" }, t)))),
      h("tbody", {}, tx.map(t => h("tr", {},
        h("td", { class: "mono" }, "#" + t.transaction_id), h("td", {}, dateTime(t.transaction_time)),
        h("td", {}, statusPill(t.transaction_type)),
        h("td", {}, h("b", {}, t.ticker), " ", h("span", { class: "sub" }, t.company_name)),
        h("td", { class: "r" }, num(t.quantity)), h("td", { class: "r" }, inr(t.price_per_share)), h("td", { class: "r" }, inr(t.total_amount)),
        h("td", { class: "r " + tone(t.realized_pl) }, t.transaction_type === "SELL" ? money(t.realized_pl) : "—"))))));
  }

  // ------------------------------------------------------------ order ticket
  async function openTicket(pre: { company_id?: number; side?: TradeSide } = {}) {
    const blocked = opts.tradeBlocked?.();
    if (blocked) { toast(blocked, "warn"); return; }
    try { market.quotes = await api.quotes(); } catch { /* keep cached quotes */ }
    let side: TradeSide = pre.side ?? "BUY", preview: TradePreview | null = null, seq = 0;
    const accountBadge = pill(personal ? "Personal account" : opts.accountLabel, personal ? "st-personal" : "st-competition");
    const sideBtns = (["BUY", "SELL"] as const).map(sd => h("button", { type: "button", class: "seg " + sd.toLowerCase(), "aria-pressed": "false", onclick: () => { side = sd; void update(); } }, sd === "BUY" ? "Buy" : "Sell"));
    const qty = h("input", { type: "number", min: 1, step: 1, value: "1", inputmode: "numeric", required: true, oninput: () => void update() });
    const picker = companyPicker({ value: pre.company_id ?? null, onPick: () => void update(), id: id + "-co" });
    const info = h("div", { class: "ticketinfo", "aria-live": "polite" });
    const fifo = h("div", { class: "fifo" });
    const err = formError();
    const review = h("button", { class: "btn", type: "submit" }, "Review order");
    const step1 = h("form", { class: "stack", onsubmit: (e: Event) => { e.preventDefault(); if (preview && !preview.warnings.length) showConfirm(preview); } },
      h("div", { class: "segs", role: "group", "aria-label": "Order side" }, sideBtns),
      field("Company", picker), field("Quantity (shares)", qty), info, fifo, err,
      h("p", { class: "note" }, "Orders execute at the latest price stored by MarketPulse when you confirm. Virtual money only."),
      h("div", { class: "mfoot" }, h("button", { type: "button", class: "ghost", onclick: () => m.close() }, "Cancel"), review));
    const content = h("div", {}, step1);
    const m = openModal("Place a virtual order", content, { badge: accountBadge });

    async function update() {
      sideBtns.forEach(b => { const on = b.classList.contains(side.toLowerCase()); b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); });
      showError(err, null); fifo.replaceChildren();
      const company = picker.get(), n = Number(qty.value);
      if (!company) { mount(info, h("p", { class: "note" }, "Pick a company to see its latest price and an estimate.")); review.disabled = true; preview = null; return; }
      const my = ++seq;
      review.disabled = true;
      mount(info, h("p", { class: "note" }, "Calculating estimate…"));
      try {
        const p = await api.previewTrade(opts.account, { company_id: company.company_id, side, quantity: n });
        if (my !== seq) return;
        preview = p;
      } catch (e) { if (my === seq) { showError(err, e); mount(info); } return; }
      renderPreview(preview);
    }
    function renderPreview(p: TradePreview) {
      mount(info, h("dl", { class: "kv" },
        h("dt", {}, "Latest price"), h("dd", {}, inr(p.price_per_share)),
        h("dt", {}, "Price time"), h("dd", { class: p.quote_stale ? "stale" : "" }, p.quote_time ? `${dateTime(p.quote_time)} (${ago(p.quote_time)})` : "No quote"),
        h("dt", {}, `Estimated ${p.side === "BUY" ? "cost" : "proceeds"}`), h("dd", {}, h("b", {}, inr(p.estimated_total))),
        h("dt", {}, p.side === "BUY" ? "Cash available" : "Shares held"), h("dd", {}, p.side === "BUY" ? inr(p.cash_available) : num(p.shares_held)),
        p.side === "BUY" ? [h("dt", {}, "Cash after order"), h("dd", { class: p.cash_available - p.estimated_total < 0 ? "dn" : "" }, inr(p.cash_available - p.estimated_total))] : null),
        p.warnings.map(w => h("p", { class: "inlinebanner", role: "alert" }, w)),
        h("small", { class: "srcnote" }, p.source === "server" ? "Estimate from the server." : "Estimate calculated in your browser; the server decides the final result."));
      if (p.side === "SELL" && p.allocations.length) mount(fifo, fifoList(p));
      review.disabled = p.warnings.length > 0;
      review.textContent = `Review ${p.side === "BUY" ? "buy" : "sell"} order`;
    }
    function fifoList(p: { allocations: TradePreview["allocations"]; estimated_realized_pl: number | null }, heading = "FIFO preview: purchases this sale will use") {
      return [h("h4", {}, heading),
        h("ul", {}, p.allocations.map(a => h("li", {},
          h("span", {}, `Trade #${a.lot_id}`, a.purchase_timestamp ? ` · bought ${dateOnly(a.purchase_timestamp)}` : "", ` at ${inr(a.purchase_price)}`),
          h("b", {}, `${a.quantity} sh`), h("em", { class: tone(a.realized_pl) }, money(a.realized_pl)),
          h("small", {}, a.lot_status === "CLOSED" ? "purchase fully sold" : `${a.remaining_quantity} left in this purchase`)))),
        p.estimated_realized_pl != null ? h("p", { class: "fifototal" }, "Realized P/L ", h("b", { class: tone(p.estimated_realized_pl) }, money(p.estimated_realized_pl))) : null];
    }
    function showConfirm(p: TradePreview) {
      const back = h("button", { type: "button", class: "ghost", onclick: () => mount(content, step1) }, "Back");
      const ok = h("button", { class: "btn" + (p.side === "SELL" ? " danger" : ""), type: "button" }, `Confirm ${p.side === "BUY" ? "buy" : "sell"}`);
      const cerr = formError();
      ok.addEventListener("click", async () => {
        showError(cerr, null);
        try {
          const r = await busy(ok, () => api.placeTrade(opts.account, { company_id: p.company_id, side: p.side, quantity: p.quantity }));
          showSuccess(r);
          void refresh();
          opts.onTraded?.(r);
        } catch (e) { showError(cerr, e); toast("Order not placed: " + (e as Error).message, "err"); }
      });
      mount(content, h("div", { class: "stack" },
        h("div", { class: "confirmbox " + p.side.toLowerCase() },
          h("span", {}, p.side === "BUY" ? "You are buying" : "You are selling"),
          h("b", {}, `${num(p.quantity)} × ${p.ticker}`),
          h("span", {}, `at about ${inr(p.price_per_share)} = ${inr(p.estimated_total)}`),
          h("small", {}, `Account: ${personal ? "Personal (My Portfolio)" : opts.accountLabel + " (competition)"}`)),
        p.side === "SELL" && p.allocations.length ? h("div", { class: "fifo" }, fifoList(p)) : null,
        h("p", { class: "note" }, "The final price is the latest stored price when the server executes the order, so it can differ slightly from this estimate."),
        cerr, h("div", { class: "mfoot" }, back, ok)));
      ok.focus();
    }
    function showSuccess(r: TradeResult) {
      mount(content, h("div", { class: "stack" },
        h("div", { class: "resultbox ok", role: "status" }, h("b", {}, r.transaction_type === "BUY" ? "Order executed: bought" : "Order executed: sold"),
          h("span", {}, `${num(r.quantity)} × ${r.ticker} at ${inr(r.price_per_share)} = ${inr(r.total_amount)}`),
          h("small", {}, `Transaction #${r.transaction_id} · ${dateTime(r.transaction_time)} · cash now ${inr(r.cash_balance)}`)),
        r.transaction_type === "SELL" && r.allocations.length ? h("div", { class: "fifo" }, fifoList({ allocations: r.allocations, estimated_realized_pl: r.realized_pl }, "FIFO allocation used by the server")) : null,
        h("div", { class: "mfoot" }, h("button", { class: "ghost", type: "button", onclick: () => { mount(content, step1); void update(); } }, "Place another order"),
          h("button", { class: "btn", type: "button", onclick: () => m.close() }, "Done"))));
      toast(r.transaction_type === "BUY" ? `Bought ${r.quantity} ${r.ticker}` : `Sold ${r.quantity} ${r.ticker} · realized ${money(r.realized_pl)}`, "ok");
    }
    void update();
  }

  void refresh();
  return { el: root, refresh, openTicket, showTab: (k: Tab) => tb.pick(k) };
}

// ----------------------------------------------------------- My Portfolio page
let mounted: { user: number; panel: ReturnType<typeof portfolioPanel> } | null = null;

function view(sub?: string) {
  const box = $("#pfRoot");
  if (!requireSignIn(box, "My Portfolio")) { mounted = null; return; }
  const tab: Tab = sub === "trades" ? "lots" : sub === "transactions" ? "tx" : "holdings";
  if (!mounted || mounted.user !== session.user!.user_id) {
    const panel = portfolioPanel({ account: PERSONAL, accountLabel: "My Portfolio", initialTab: tab });
    mounted = { user: session.user!.user_id, panel };
    mount(box, panel.el);
  } else {
    if (sub) mounted.panel.showTab(tab);
    void mounted.panel.refresh();
  }
}

export function initPortfolio() {
  register("portfolio", view);
  session.onChange(() => { mounted = null; });
}
