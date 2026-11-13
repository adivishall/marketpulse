const $ = s => document.querySelector(s);
const el = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };
const inr = n => n == null || n === "" || isNaN(n) ? "—" : "₹" + Number(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = n => n == null || isNaN(n) ? "—" : Number(n).toLocaleString("en-IN");
const dt = v => { if (!v) return "—"; const d = new Date(v); return isNaN(d) ? String(v) : d.toLocaleString("en-IN"); };
const S = { companies: [], quotes: [], sectors: [], histCount: null, errors: [], sort: { k: "company_name", d: 1 }, page: 1, per: 10, q: "", sector: "", sel: null, view: "overview" };
const TITLES = { overview: "Overview", companies: "Company Detail", sectors: "Sector Analysis", trends: "Historical Trends", status: "Data & System Status",
  portfolio: "My Portfolio", alerts: "Smart Alerts", arena: "Trading Arena" };

async function load() {
  $("#refresh").disabled = true; $("#conn").className = "pill"; $("#conn").textContent = "Loading…";
  const names = ["companies", "quotes", "sectors"];
  const res = await Promise.allSettled([Api.companies(), Api.quotes(), Api.sectors()]);
  S.errors = [];
  res.forEach((r, i) => { if (r.status === "fulfilled") S[names[i]] = Array.isArray(r.value) ? r.value : []; else { S.errors.push(r.reason.message); S[names[i]] = []; } });
  try { S.histCount = (await Api.allPrices()).length; } catch (e) { S.histCount = null; }
  const ok = S.errors.length < 3;
  $("#conn").className = "pill " + (ok ? "ok" : "bad"); $("#conn").textContent = ok ? "API connected" : "API unreachable";
  const b = $("#banner"); b.hidden = !S.errors.length;
  b.textContent = S.errors.length ? `Could not load: ${S.errors.join("; ")}. Check that Flask is running at ${API_BASE} and CORS is enabled.` : "";
  const lu = S.quotes.map(q => q.last_updated).filter(Boolean).sort().pop();
  $("#upd").textContent = dt(lu);
  fillSelects(); render(); $("#refresh").disabled = false;
}
function rows() {
  const qm = new Map(S.quotes.map(q => [q.company_id, q]));
  const base = S.companies.length ? S.companies : S.quotes;
  return base.map(c => { const q = qm.get(c.company_id) || {}; return { ...q, ...c, sector_name: c.sector_name || q.sector_name, hasQuote: qm.has(c.company_id) }; });
}
function fillSelects() {
  const f = (sel, opts, keep) => { const s = $(sel), v = keep || s.value; s.replaceChildren(...opts); if ([...s.options].some(o => o.value === v)) s.value = v; };
  f("#secFilter", [new Option("All sectors", ""), ...S.sectors.map(s => new Option(s.sector_name, s.sector_name))], S.sector);
  const co = () => S.companies.map(c => new Option(`${c.company_name} (${c.ticker})`, c.company_id));
  f("#dSel", co(), S.sel); f("#tSel", co(), S.sel);
}
function renderKpis() {
  const k = $("#kpis"); k.replaceChildren();
  const items = [["▦", "Total Companies", S.companies.length], ["◧", "Companies with Quotes", S.quotes.length],
    ["◔", "Sectors", S.sectors.length], ["∿", "Historical Records", S.histCount == null ? "Unavailable" : num(S.histCount)]];
  items.forEach(([i, l, v]) => { const d = el("div", "kpi"); d.append(el("i", "", i), el("span", "", l), el("b", "", typeof v === "number" ? num(v) : v)); k.append(d); });
}
function renderTable() {
  const tb = $("#tbl tbody"); tb.replaceChildren();
  const q = S.q.toLowerCase();
  let r = rows().filter(x => (!q || (x.company_name || "").toLowerCase().includes(q) || (x.ticker || "").toLowerCase().includes(q)) && (!S.sector || x.sector_name === S.sector));
  const { k, d } = S.sort;
  r.sort((a, b) => { const x = a[k], y = b[k]; if (x == null) return 1; if (y == null) return -1; return (typeof x === "number" ? x - y : String(x).localeCompare(String(y))) * d; });
  const pages = Math.max(1, Math.ceil(r.length / S.per)); S.page = Math.min(S.page, pages);
  if (!r.length) { const tr = el("tr"), td = el("td", "empty", S.errors.length ? "Data could not be loaded." : "No companies match your search."); td.colSpan = 9; tr.append(td); tb.append(tr); }
  r.slice((S.page - 1) * S.per, S.page * S.per).forEach(x => {
    const tr = el("tr"); tr.tabIndex = 0; tr.onclick = () => openCompany(x.company_id); tr.onkeydown = e => e.key === "Enter" && openCompany(x.company_id);
    const cells = [[x.company_name], [x.ticker, "tk"], [x.sector_name], [x.exchange], [inr(x.current_price), "r"], [inr(x.day_high), "r"], [inr(x.day_low), "r"], [num(x.volume), "r"], [dt(x.last_updated)]];
    cells.forEach(([t, c]) => tr.append(el("td", c || "", t == null || t === "" ? "—" : t))); tb.append(tr);
  });
  $("#pinfo").textContent = `Page ${S.page} of ${pages} · ${r.length} companies`; $("#prev").disabled = S.page <= 1; $("#next").disabled = S.page >= pages;
}
async function openCompany(id) { S.sel = String(id); fillSelects(); $("#dSel").value = S.sel; $("#tSel").value = S.sel; show("companies"); }
async function renderDetail() {
  const g = $("#dGrid"); g.replaceChildren(); if (!S.sel) { g.append(el("p", "empty", "Select a company to see its stored quote.")); return; }
  g.append(el("div", "sk"));
  let c = {}; try { const r = await Api.company(S.sel); c = Array.isArray(r) ? r[0] || {} : r; } catch (e) { g.replaceChildren(el("p", "empty", "Could not load company: " + e.message)); return; }
  const q = S.quotes.find(x => String(x.company_id) === S.sel) || {}; const m = { ...q, ...c };
  $("#dName").textContent = `${m.company_name || "—"} (${m.ticker || "—"})`; g.replaceChildren();
  [["Sector", m.sector_name], ["Exchange", m.exchange], ["Current price", inr(m.current_price)], ["Open", inr(m.open_price)], ["Day high", inr(m.day_high)], ["Day low", inr(m.day_low)], ["Volume", num(m.volume)], ["Last updated", dt(m.last_updated)]]
    .forEach(([l, v]) => { const d = el("div"); d.append(el("small", "", l), el("b", "", v == null || v === "" ? "—" : v)); g.append(d); });
  chart("cDetail", "dNote", 90, false);
}
async function chart(canvas, noteId, limit, ohlc) {
  const note = $("#" + noteId); note.textContent = "Loading…";
  try {
    const recs = await Api.prices(S.sel, limit);
    if (!Array.isArray(recs) || !recs.length) { Charts.kill(canvas); note.textContent = "No historical records stored for this company."; return; }
    Charts.price(canvas, recs, ohlc); note.textContent = `${recs.length} stored records plotted oldest to newest.`;
  } catch (e) { Charts.kill(canvas); note.textContent = "Could not load history: " + e.message; }
}
function renderSectors() {
  const c = $("#secCards"); c.replaceChildren();
  S.sectors.forEach(s => { const d = el("div", "sc"); d.append(el("span", "", "Sector"), el("b", "", s.sector_name), el("span", "", `${num(s.company_count)} companies`)); c.append(d); d.style.cursor = "pointer"; d.onclick = () => { S.sector = s.sector_name; fillSelects(); $("#secFilter").value = s.sector_name; show("overview"); }; });
  if (!S.sectors.length) { c.append(el("p", "empty", "No sector data.")); return; }
  Charts.doughnut("cSec", S.sectors.map(s => s.sector_name), S.sectors.map(s => s.company_count));
  const grp = {}; S.quotes.forEach(q => { if (q.current_price != null && q.sector_name) (grp[q.sector_name] ||= []).push(Number(q.current_price)); });
  const keys = Object.keys(grp); Charts.bar("cSecAvg", keys, keys.map(k => +(grp[k].reduce((a, b) => a + b, 0) / grp[k].length).toFixed(2)));
}
function renderStatus() {
  const d = $("#stat"); d.replaceChildren();
  const lu = S.quotes.map(q => q.last_updated).filter(Boolean).sort().pop();
  [["Flask API", S.errors.length < 3 ? `Reachable at ${API_BASE}` : "Unreachable"], ["Companies returned", num(S.companies.length)], ["Quotes available", num(S.quotes.length)],
   ["Latest quote timestamp", dt(lu)], ["Historical records loaded", S.histCount == null ? "Unavailable" : num(S.histCount)], ["Errors", S.errors.join("; ") || "None"]]
    .forEach(([k, v]) => d.append(el("dt", "", k), el("dd", "", v)));
}
function render() { renderKpis(); renderTable(); renderStatus(); if (S.view === "sectors") renderSectors(); if (S.view === "companies") renderDetail(); }
function show(v, sub) {
  const want = "#" + v + (sub ? "/" + sub : "");
  if (location.hash !== want) history.replaceState(null, "", want);
  S.view = v; document.querySelectorAll(".view").forEach(s => s.hidden = s.id !== "v-" + v);
  document.querySelectorAll("nav a").forEach(a => a.classList.toggle("on", a.dataset.v === v));
  $("#title").textContent = $("#crumb").textContent = TITLES[v]; document.body.classList.remove("open");
  if (v === "sectors") renderSectors(); if (v === "companies") renderDetail();
  if (v === "trends") { if (!S.sel && S.companies[0]) { S.sel = String(S.companies[0].company_id); $("#tSel").value = S.sel; } loadTrend(); }
  if (v === "portfolio") Portfolio.view(sub);
  if (v === "alerts") Alerts.view();
  if (v === "arena") Arena.route();
  window.scrollTo(0, 0);
}
function route() { const [v, sub] = location.hash.slice(1).split("/"); show(TITLES[v] ? v : "overview", sub); }
window.addEventListener("hashchange", route);
function loadTrend() {
  if (!S.sel) { $("#tNote").textContent = "No companies available."; return; }
  const c = S.companies.find(x => String(x.company_id) === S.sel); $("#tName").textContent = c ? `${c.company_name} (${c.ticker})` : "Historical prices";
  chart("cTrend", "tNote", $("#tLim").value, $("#tOhlc").checked);
}
document.querySelectorAll("nav a").forEach(a => a.onclick = e => { e.preventDefault(); location.hash === "#" + a.dataset.v ? show(a.dataset.v) : (location.hash = a.dataset.v); });
document.querySelectorAll("th[data-k]").forEach(th => th.onclick = () => { S.sort = { k: th.dataset.k, d: S.sort.k === th.dataset.k ? -S.sort.d : 1 }; renderTable(); });
$("#search").oninput = e => { S.q = e.target.value; S.page = 1; if (S.view !== "overview") show("overview"); renderTable(); };
$("#secFilter").onchange = e => { S.sector = e.target.value; S.page = 1; renderTable(); };
$("#prev").onclick = () => { S.page--; renderTable(); }; $("#next").onclick = () => { S.page++; renderTable(); };
$("#dSel").onchange = e => { S.sel = e.target.value; $("#tSel").value = S.sel; renderDetail(); };
$("#tSel").onchange = e => { S.sel = e.target.value; $("#dSel").value = S.sel; loadTrend(); };
$("#tLim").onchange = loadTrend; $("#tOhlc").onchange = loadTrend;
$("#refresh").onclick = load; $("#collapse").onclick = () => document.body.classList.toggle("col");
$("#burger").onclick = () => document.body.classList.toggle("open");
// load() is started from js/main.js once every feature module is defined.