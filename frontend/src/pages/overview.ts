// Existing MarketPulse market-data pages: Overview, Company Detail, Sector Analysis,
// Historical Trends, Data & System Status (ported from the original app.js).
import { api } from "../api";
import { config } from "../config";
import { $, h, mount } from "../lib/dom";
import { dateTime, inr, num } from "../lib/format";
import { market } from "../state/market";
import { go, register, route } from "../router";
import * as Charts from "../components/charts";
import type { Quote } from "../types/models";

type Row = Partial<Quote> & { company_id: number; company_name: string; ticker: string; hasQuote: boolean };
const st = { sort: { k: "company_name" as keyof Row, d: 1 }, page: 1, per: 10, q: "", sector: "", sel: null as string | null };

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
  fillSelects(); renderKpis(); renderTable(); renderStatus();
  if (route.view === "sectors") renderSectors();
  if (route.view === "companies") void renderDetail();
  refresh.disabled = false;
}

const latestQuoteTime = () => market.quotes.map(q => q.last_updated).filter(Boolean).sort().pop() ?? null;

function rows(): Row[] {
  const base = market.companies.length ? market.companies : market.quotes;
  return base.map(c => {
    const q = market.quoteOf(c.company_id);
    return { ...q, ...c, sector_name: c.sector_name ?? q?.sector_name ?? null, hasQuote: !!q };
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

function renderKpis() {
  mount($("#kpis"), ([["▦", "Total companies", num(market.companies.length)], ["◧", "Companies with quotes", num(market.quotes.length)],
    ["◔", "Sectors", num(market.sectors.length)], ["∿", "Historical records", market.historyCount == null ? "Unavailable" : num(market.historyCount)]] as const)
    .map(([i, l, v]) => h("div", { class: "kpi" }, h("i", { "aria-hidden": "true" }, i), h("span", {}, l), h("b", {}, v))));
}

function renderTable() {
  const q = st.q.toLowerCase();
  const r = rows().filter(x => (!q || x.company_name.toLowerCase().includes(q) || x.ticker.toLowerCase().includes(q)) && (!st.sector || x.sector_name === st.sector));
  const { k, d } = st.sort;
  r.sort((a, b) => { const x = a[k], y = b[k]; if (x == null) return 1; if (y == null) return -1; return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y))) * d; });
  const pages = Math.max(1, Math.ceil(r.length / st.per));
  st.page = Math.min(st.page, pages);
  const tb = $("#tbl tbody");
  if (!r.length) { mount(tb, h("tr", {}, h("td", { class: "empty", colspan: 9 }, market.errors.length ? "Data could not be loaded." : "No companies match your search."))); }
  else mount(tb, r.slice((st.page - 1) * st.per, st.page * st.per).map(x => h("tr", { tabindex: 0, onclick: () => openCompany(x.company_id), onkeydown: (e: Event) => { if ((e as KeyboardEvent).key === "Enter") openCompany(x.company_id); } },
    h("td", {}, x.company_name), h("td", { class: "tk" }, x.ticker), h("td", {}, x.sector_name ?? "—"), h("td", {}, x.exchange ?? "—"),
    h("td", { class: "r" }, inr(x.current_price)), h("td", { class: "r" }, inr(x.day_high)), h("td", { class: "r" }, inr(x.day_low)),
    h("td", { class: "r" }, num(x.volume)), h("td", {}, dateTime(x.last_updated)))));
  $("#pinfo").textContent = `Page ${st.page} of ${pages} · ${r.length} companies`;
  $<HTMLButtonElement>("#prev").disabled = st.page <= 1; $<HTMLButtonElement>("#next").disabled = st.page >= pages;
}

function openCompany(id: number) { st.sel = String(id); fillSelects(); go("companies"); }

async function renderDetail() {
  const g = $("#dGrid");
  if (!st.sel && market.companies[0]) st.sel = String(market.companies[0].company_id);
  if (!st.sel) { mount(g, h("p", { class: "empty" }, "Select a company to see its stored quote.")); return; }
  $<HTMLSelectElement>("#dSel").value = st.sel;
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
  Charts.doughnut("cSec", market.sectors.map(s => s.sector_name), market.sectors.map(s => s.company_count));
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
  $("#dSel").addEventListener("change", e => { st.sel = (e.target as HTMLSelectElement).value; void renderDetail(); });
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
