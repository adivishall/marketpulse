// Existing MarketPulse market-data pages: Overview, Company Detail, Sector Analysis,
// Historical Trends, Data & System Status (ported from the original app.js).
import { api } from "../api";
import { config } from "../config";
import { $, h, mount } from "../lib/dom";
import { dateTime, inr, num, pct, timeOnly, tone } from "../lib/format";
import { market } from "../state/market";
import { watchlist } from "../state/watchlist";
import { session } from "../state/session";
import { openLogin } from "../components/authUi";
import { toast } from "../components/ui";
import { go, register, route } from "../router";
import * as Charts from "../components/charts";
import type { Quote } from "../types/models";

type Row = Partial<Quote> & { company_id: number; company_name: string; ticker: string; hasQuote: boolean; change_pct: number | null };

/** % change of the latest price versus the session open (null when either is missing). */
export const changeVsOpen = (q?: Partial<Quote>): number | null =>
  q && q.current_price != null && q.open_price ? Math.round(((q.current_price - q.open_price) / q.open_price) * 10000) / 100 : null;
const st = { sort: { k: "company_name" as keyof Row, d: 1 }, page: 1, per: 10, q: "", sector: "", sel: null as string | null, watchOnly: false };

export async function loadMarket() {
  const refresh = $<HTMLButtonElement>("#refresh"), conn = $("#conn");
  refresh.disabled = true; conn.className = "pill"; conn.textContent = "Loading…";
  const [co, qu, se] = await Promise.allSettled([api.companies(), api.quotes(), api.sectors()]);
  market.errors = [];
  const take = <T,>(r: PromiseSettledResult<T[]>): T[] => { if (r.status === "fulfilled") return Array.isArray(r.value) ? r.value : []; market.errors.push((r.reason as Error).message); return []; };
  market.companies = take(co); market.quotes = take(qu); market.sectors = take(se);
  market.historyCount = await api.historyRecordCount();
  const ok = market.errors.length < 3;
  conn.className = "pill " + (ok ? "ok" : "bad");
  conn.textContent = api.mode === "mock" ? "Demo API" : ok ? "API connected" : "API unreachable";
  const banner = $("#banner");
  banner.hidden = !market.errors.length;
  banner.textContent = market.errors.length ? `Could not load market data: ${[...new Set(market.errors)].join(" ")} (API base URL: ${config.apiBaseUrl})` : "";
  $("#upd").textContent = dateTime(latestQuoteTime());
  fillSelects(); renderKpis(); renderTape(); renderTable(); renderStatus();
  if (route.view === "sectors") renderSectors();
  if (route.view === "companies") void renderDetail();
  refresh.disabled = false;
}

const latestQuoteTime = () => market.quotes.map(q => q.last_updated).filter(Boolean).sort().pop() ?? null;

function rows(): Row[] {
  const base = market.companies.length ? market.companies : market.quotes;
  return base.map(c => {
    const q = market.quoteOf(c.company_id);
    return { ...q, ...c, sector_name: c.sector_name ?? q?.sector_name ?? null, hasQuote: !!q, change_pct: changeVsOpen(q) };
  });
}

function fillSelects() {
  const fill = (sel: string, opts: HTMLOptionElement[], keep: string | null) => {
    const s = $<HTMLSelectElement>(sel), v = keep ?? s.value;
    s.replaceChildren(...opts);
    if ([...s.options].some(o => o.value === v)) s.value = v;
  };
  fill("#secFilter", [new Option("All sectors", ""), ...market.sectors.map(s => new Option(s.sector_name, s.sector_name))], st.sector);
  const co = () => market.companies.map(c => new Option(`${c.company_name} (${c.ticker})`, String(c.company_id)));
  fill("#dSel", co(), st.sel); fill("#tSel", co(), st.sel);
}

const changeChip = (c: number | null) => h("span", { class: "chg " + tone(c) }, c == null ? "—" : (c > 0 ? "▲ " : c < 0 ? "▼ " : "") + pct(c).replace(/^[+−]/, ""));

function movers() {
  const withChange = market.quotes.map(q => ({ q, c: changeVsOpen(q) })).filter((x): x is { q: Quote; c: number } => x.c != null);
  const sorted = [...withChange].sort((a, b) => b.c - a.c);
  return { up: withChange.filter(x => x.c > 0).length, down: withChange.filter(x => x.c < 0).length, flat: withChange.filter(x => x.c === 0).length,
    best: sorted[0], worst: sorted[sorted.length - 1], volume: market.quotes.reduce((s, q) => s + (q.volume ?? 0), 0) };
}

function renderKpis() {
  const m = movers(), total = m.up + m.down + m.flat || 1;
  const mover = (label: string, x: { q: Quote; c: number } | undefined) => h("button", { class: "kpi mover", onclick: () => x && openCompany(x.q.company_id), disabled: !x },
    h("span", {}, label), x ? [h("b", {}, x.q.ticker), h("div", { class: "kpirow" }, h("strong", {}, inr(x.q.current_price)), changeChip(x.c)), h("small", {}, x.q.company_name)] : h("b", {}, "—"));
  mount($("#kpis"),
    h("div", { class: "kpi hero" }, h("span", {}, "Companies tracked"), h("b", { class: "big" }, num(market.companies.length)),
      h("small", {}, `${num(market.sectors.length)} sectors · ${num(market.quotes.length)} with live quotes`)),
    h("div", { class: "kpi" }, h("span", {}, "Market breadth (vs open)"),
      h("b", {}, h("span", { class: "up" }, `${m.up} ▲`), h("span", { class: "sep" }, " / "), h("span", { class: "dn" }, `${m.down} ▼`)),
      h("div", { class: "breadth", role: "img", "aria-label": `${m.up} advancing, ${m.down} declining` },
        h("i", { class: "up", style: `width:${(m.up / total) * 100}%` }), h("i", { class: "flat", style: `width:${(m.flat / total) * 100}%` }), h("i", { class: "dn", style: `width:${(m.down / total) * 100}%` })),
      h("small", {}, `Volume ${num(m.volume)}`)),
    mover("Top gainer", m.best && m.best.c > 0 ? m.best : undefined),
    mover("Top loser", m.worst && m.worst.c < 0 ? m.worst : undefined));
}

/** Scrolling strip of latest prices (duplicated once so the loop is seamless). */
function renderTape() {
  const tape = $("#tape");
  if (!market.quotes.length) { tape.hidden = true; return; }
  tape.hidden = false;
  const items = () => market.quotes.map(q => h("button", { class: "tick", onclick: () => openCompany(q.company_id), tabindex: -1 },
    h("b", {}, q.ticker), h("span", {}, inr(q.current_price)), changeChip(changeVsOpen(q))));
  mount(tape, h("div", { class: "tapetrack" }, h("div", { class: "tapeset" }, items()), h("div", { class: "tapeset", "aria-hidden": "true" }, items())));
}

function renderTable() {
  const q = st.q.toLowerCase();
  const r = rows().filter(x => (!q || x.company_name.toLowerCase().includes(q) || x.ticker.toLowerCase().includes(q)) && (!st.sector || x.sector_name === st.sector)
    && (!st.watchOnly || watchlist.has(x.company_id)));
  renderWatchControls();
  const { k, d } = st.sort;
  r.sort((a, b) => { const x = a[k], y = b[k]; if (x == null) return 1; if (y == null) return -1; return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y))) * d; });
  const pages = Math.max(1, Math.ceil(r.length / st.per));
  st.page = Math.min(st.page, pages);
  const tb = $("#tbl tbody");
  const none = market.errors.length ? "Data could not be loaded."
    : st.watchOnly && !watchlist.ids.size ? "Your watchlist is empty. Tap the ☆ next to a company to add it." : "No companies match your search.";
  if (!r.length) { mount(tb, h("tr", {}, h("td", { class: "empty", colspan: 10 }, none))); }
  else mount(tb, r.slice((st.page - 1) * st.per, st.page * st.per).map(x => h("tr", { tabindex: 0, onclick: () => openCompany(x.company_id), onkeydown: (e: Event) => { if ((e as KeyboardEvent).key === "Enter") openCompany(x.company_id); } },
    h("td", { class: "starcol" }, starButton(x.company_id, x.ticker)), h("td", {}, h("b", {}, x.company_name)), h("td", { class: "tk" }, x.ticker), h("td", {}, h("span", { class: "sector" }, x.sector_name ?? "—")),
    h("td", { class: "r price" }, inr(x.current_price)), h("td", { class: "r" }, changeChip(x.change_pct)), h("td", { class: "r" }, inr(x.day_high)), h("td", { class: "r" }, inr(x.day_low)),
    h("td", { class: "r" }, num(x.volume)), h("td", { class: "sub", title: dateTime(x.last_updated) }, timeOnly(x.last_updated) || "—"))));
  $("#pinfo").textContent = `Page ${st.page} of ${pages} · ${r.length} companies`;
  $<HTMLButtonElement>("#prev").disabled = st.page <= 1; $<HTMLButtonElement>("#next").disabled = st.page >= pages;
}

/** Adds or removes a stock, asking the user to sign in first when needed. */
async function toggleWatch(id: number, ticker: string) {
  if (!session.user) { openLogin("Sign in to keep a watchlist."); return; }
  try {
    const added = await watchlist.toggle(id);
    toast(added ? `${ticker} added to your watchlist` : `${ticker} removed from your watchlist`, "ok");
  } catch (e) { toast((e as Error).message, "err"); }
}

function starButton(id: number, ticker: string) {
  const on = watchlist.has(id);
  return h("button", { class: "star" + (on ? " on" : ""), type: "button", "aria-pressed": String(on),
    "aria-label": `${on ? "Remove" : "Add"} ${ticker} ${on ? "from" : "to"} watchlist`, title: on ? "Remove from watchlist" : "Add to watchlist",
    onclick: (e: Event) => { e.stopPropagation(); void toggleWatch(id, ticker); },
    onkeydown: (e: Event) => e.stopPropagation() }, on ? "★" : "☆");
}

function renderWatchControls() {
  const f = $<HTMLButtonElement>("#wlFilter");
  f.setAttribute("aria-pressed", String(st.watchOnly));
  f.classList.toggle("on", st.watchOnly);
  f.textContent = `${st.watchOnly ? "★" : "☆"} Watchlist${session.user && watchlist.ids.size ? ` (${watchlist.ids.size})` : ""}`;
  const d = $<HTMLButtonElement>("#dStar"), id = Number(st.sel), on = !!st.sel && watchlist.has(id);
  d.hidden = !st.sel;
  d.setAttribute("aria-pressed", String(on));
  d.classList.toggle("on", on);
  d.textContent = on ? "★ In your watchlist" : "☆ Add to watchlist";
}

function openCompany(id: number) { st.sel = String(id); fillSelects(); go("companies"); }

async function renderDetail() {
  const g = $("#dGrid");
  if (!st.sel && market.companies[0]) st.sel = String(market.companies[0].company_id);
  if (!st.sel) { mount(g, h("p", { class: "empty" }, "Select a company to see its stored quote.")); return; }
  $<HTMLSelectElement>("#dSel").value = st.sel;
  renderWatchControls();
  mount(g, h("div", { class: "sk" }));
  let c: Quote;
  try { c = await api.company(Number(st.sel)); } catch (e) { mount(g, h("p", { class: "empty" }, "Could not load company: " + (e as Error).message)); return; }
  const m = { ...market.quoteOf(Number(st.sel)), ...c };
  $("#dName").textContent = `${m.company_name ?? "—"} (${m.ticker ?? "—"})`;
  mount(g, ([["Sector", m.sector_name], ["Exchange", m.exchange], ["Current price", inr(m.current_price)], ["Open", inr(m.open_price)], ["Day high", inr(m.day_high)],
    ["Day low", inr(m.day_low)], ["Volume", num(m.volume)], ["Last updated", dateTime(m.last_updated)]] as Array<[string, string | null]>)
    .map(([l, v]) => h("div", {}, h("small", {}, l), h("b", {}, v || "—"))));
  void chart("cDetail", "dNote", 90, false);
}

async function chart(canvas: string, noteId: string, limit: number, ohlc: boolean) {
  const note = $("#" + noteId);
  note.textContent = "Loading…";
  try {
    const recs = await api.priceHistory(Number(st.sel), limit);
    if (!recs.length) { Charts.kill(canvas); note.textContent = "No historical records stored for this company."; return; }
    Charts.priceChart(canvas, recs, ohlc);
    note.textContent = `${recs.length} stored records plotted oldest to newest.`;
  } catch (e) { Charts.kill(canvas); note.textContent = "Could not load history: " + (e as Error).message; }
}

function renderSectors() {
  const box = $("#secCards");
  if (!market.sectors.length) { mount(box, h("p", { class: "empty" }, "No sector data.")); return; }
  mount(box, market.sectors.map(s => h("button", { class: "sc", onclick: () => { st.sector = s.sector_name; fillSelects(); go("overview"); } },
    h("span", {}, "Sector"), h("b", {}, s.sector_name), h("span", {}, `${num(s.company_count)} companies`))));
  Charts.doughnut("cSec", market.sectors.map(s => s.sector_name), market.sectors.map(s => s.company_count), { title: "Companies", value: num(market.companies.length) });
  const grp: Record<string, number[]> = {};
  market.quotes.forEach(q => { if (q.current_price != null && q.sector_name) (grp[q.sector_name] ||= []).push(q.current_price); });
  const keys = Object.keys(grp);
  Charts.bar("cSecAvg", keys, keys.map(k => +(grp[k].reduce((a, b) => a + b, 0) / grp[k].length).toFixed(2)), "Average stored quote (₹)");
}

function renderStatus() {
  mount($("#stat"), ([["API mode", api.mode === "mock" ? "Mock (in-browser demo data, no backend)" : `Live: ${config.apiBaseUrl}`],
    ["Backend", market.errors.length < 3 ? "Reachable" : "Unreachable"], ["Companies returned", num(market.companies.length)], ["Quotes available", num(market.quotes.length)],
    ["Latest quote timestamp", dateTime(latestQuoteTime())], ["Historical records loaded", market.historyCount == null ? "Unavailable" : num(market.historyCount)],
    ["Errors", market.errors.join("; ") || "None"]] as const).flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)]));
}

function loadTrend() {
  if (!st.sel && market.companies[0]) st.sel = String(market.companies[0].company_id);
  if (!st.sel) { $("#tNote").textContent = "No companies available."; return; }
  $<HTMLSelectElement>("#tSel").value = st.sel;
  const c = market.companies.find(x => String(x.company_id) === st.sel);
  $("#tName").textContent = c ? `${c.company_name} (${c.ticker})` : "Historical prices";
  void chart("cTrend", "tNote", Number($<HTMLSelectElement>("#tLim").value), $<HTMLInputElement>("#tOhlc").checked);
}

export function initOverview() {
  document.querySelectorAll<HTMLElement>("th[data-k]").forEach(th => th.addEventListener("click", () => {
    const k = th.dataset.k as keyof Row;
    st.sort = { k, d: st.sort.k === k ? -st.sort.d : 1 };
    renderTable();
  }));
  $<HTMLInputElement>("#search").addEventListener("input", e => { st.q = (e.target as HTMLInputElement).value; st.page = 1; if (route.view !== "overview") go("overview"); renderTable(); });
  $("#secFilter").addEventListener("change", e => { st.sector = (e.target as HTMLSelectElement).value; st.page = 1; renderTable(); });
  $("#prev").addEventListener("click", () => { st.page--; renderTable(); });
  $("#next").addEventListener("click", () => { st.page++; renderTable(); });
  $("#dSel").addEventListener("change", e => { st.sel = (e.target as HTMLSelectElement).value; renderWatchControls(); void renderDetail(); });
  $("#wlFilter").addEventListener("click", () => {
    if (!session.user) { openLogin("Sign in to see your watchlist."); return; }
    st.watchOnly = !st.watchOnly; st.page = 1; renderTable();
  });
  $("#dStar").addEventListener("click", () => {
    const c = market.companies.find(x => String(x.company_id) === st.sel);
    if (c) void toggleWatch(c.company_id, c.ticker);
  });
  watchlist.onChange(() => { if (!session.user) st.watchOnly = false; renderTable(); });
  $("#tSel").addEventListener("change", e => { st.sel = (e.target as HTMLSelectElement).value; loadTrend(); });
  $("#tLim").addEventListener("change", loadTrend);
  $("#tOhlc").addEventListener("change", loadTrend);
  $("#refresh").addEventListener("click", () => void loadMarket());
  register("overview", () => renderTable());
  register("companies", () => void renderDetail());
  register("sectors", renderSectors);
  register("trends", loadTrend);
  register("status", renderStatus);
}
