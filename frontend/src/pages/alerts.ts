// Smart Alerts dashboard + create/edit dialog. The backend evaluates alerts after each
// market-data update; this page only shows and manages them.
import { api } from "../api";
import { $, h, mount, type Child } from "../lib/dom";
import { ago, dateTime, inr, num, pct, tone } from "../lib/format";
import { market } from "../state/market";
import { session } from "../state/session";
import { register, route } from "../router";
import { requireSignIn } from "../components/authUi";
import { companyPicker } from "../components/companyPicker";
import { busy, chips, confirmDialog, emptyState, errorBox, field, formError, openModal, showError, skeleton, statusPill, toast } from "../components/ui";
import type { Alert, AlertInput, AlertsResponse, AlertStatus, AlertType, Quote } from "../types/models";

export const ALERT_TYPES: Record<AlertType, { icon: string; label: string; help: string }> = {
  PRICE_ABOVE: { icon: "▲", label: "Price rises above", help: "Fires once when the price moves from below your target to at or above it." },
  PRICE_BELOW: { icon: "▼", label: "Price falls below", help: "Fires once when the price moves from above your target to at or below it." },
  PCT_CHANGE: { icon: "%", label: "Percentage move", help: "Fires once when the % change from the reference price crosses your threshold." },
  DAY_HIGH: { icon: "⤒", label: "New day high", help: "Fires at most once per trading day when the stock sets a new intraday high. Needs day-high data from the feed." },
  DAY_LOW: { icon: "⤓", label: "New day low", help: "Fires at most once per trading day when the stock sets a new intraday low. Needs day-low data from the feed." },
};
type Filter = AlertStatus | "ALL";
const st = { data: null as AlertsResponse | null, filter: "ACTIVE" as Filter, q: "", seq: 0 };

async function view() {
  const box = $("#alertsRoot");
  if (!requireSignIn(box, "Smart Alerts")) return;
  const my = ++st.seq;
  if (!st.data) mount(box, skeleton(3, true));
  try {
    const data = await api.alerts();
    if (my !== st.seq) return;
    st.data = data;
  } catch (e) { if (my === st.seq) mount(box, errorBox("Could not load alerts: " + (e as Error).message, () => void view())); return; }
  draw();
}
export const refreshAlertsIfOpen = () => { if (route.view === "alerts" && session.user) void view(); };

function draw() {
  const box = $("#alertsRoot"), d = st.data!, c = d.counts;
  const kpi = (key: AlertStatus, label: string, cls: string, sub: string) => h("button", { class: "kpi kbtn" + (st.filter === key ? " on" : ""), "aria-pressed": String(st.filter === key), onclick: () => { st.filter = key; draw(); } },
    h("span", {}, label), h("b", { class: cls }, num(c[key])), h("small", {}, sub));
  const grid = h("div", { class: "agrid" });
  const drawGrid = () => {
    const list = d.alerts.filter(a => (st.filter === "ALL" || a.alert_status === st.filter) && (!st.q || a.ticker.toLowerCase().includes(st.q) || a.company_name.toLowerCase().includes(st.q)));
    mount(grid, list.length ? list.map(card) : emptyState(
      d.alerts.length ? `No ${st.filter === "ALL" ? "" : st.filter.toLowerCase() + " "}alerts${st.q ? " for this search" : ""}` : "No alerts yet",
      d.alerts.length ? undefined : "Create an alert and MarketPulse checks it every time new prices are stored.",
      !d.alerts.length ? h("button", { class: "btn", onclick: () => void openEditor() }, "Create your first alert") : null));
  };
  drawGrid();
  mount(box,
    h("div", { class: "kpis" }, kpi("ACTIVE", "Active", "ac", "being checked"), kpi("TRIGGERED", "Triggered", "up", "condition met"), kpi("PAUSED", "Paused", "mut", "not checked"), kpi("EXPIRED", "Expired", "mut", "past expiry")),
    h("div", { class: "card" },
      h("div", { class: "bar" },
        chips<Filter>([["ALL", "All"], ["ACTIVE", "Active"], ["TRIGGERED", "Triggered"], ["PAUSED", "Paused"], ["EXPIRED", "Expired"]], st.filter, v => { st.filter = v; draw(); }, "Alert status"),
        h("div", { class: "ctl" }, h("input", { type: "search", placeholder: "Filter by company", value: st.q, "aria-label": "Filter alerts by company", oninput: (e: Event) => { st.q = (e.target as HTMLInputElement).value.trim().toLowerCase(); drawGrid(); } }),
          h("button", { class: "btn", onclick: () => void openEditor() }, "+ New alert"))),
      grid),
    history());
}

function gauge(a: Alert): Child {
  const cur = a.current_price;
  if (a.alert_type === "PRICE_ABOVE" || a.alert_type === "PRICE_BELOW") {
    if (cur == null || a.target_value == null) return h("p", { class: "note" }, "No price stored yet.");
    const tgt = a.target_value, lo = Math.min(cur, tgt) * 0.97, hi = Math.max(cur, tgt) * 1.03;
    const pos = (v: number) => (((v - lo) / (hi - lo)) * 100).toFixed(1) + "%";
    const reached = a.alert_type === "PRICE_ABOVE" ? cur >= tgt : cur <= tgt, gap = Math.abs(tgt - cur);
    return h("div", { class: "gauge" },
      h("div", { class: "track", role: "img", "aria-label": `Current ${inr(cur)}, target ${inr(tgt)}` }, h("i", { class: "tgt", style: `left:${pos(tgt)}` }), h("i", { class: "cur" + (reached ? " hit" : ""), style: `left:${pos(cur)}` })),
      h("div", { class: "glabels" }, h("span", {}, "Now ", h("b", {}, inr(cur))), h("span", {}, "Target ", h("b", {}, inr(tgt)))),
      h("p", { class: "note" }, reached ? (a.alert_status === "ACTIVE" ? "Already past the target; fires only on a fresh crossing." : "Target reached.") : `${inr(gap)} (${((gap / cur) * 100).toFixed(2)}%) to go`));
  }
  if (a.alert_type === "PCT_CHANGE") {
    const ch = a.current_change_pct ?? null, tgt = a.target_value ?? 0;
    const fill = ch == null ? 0 : Math.max(0, Math.min(100, ((tgt > 0 ? ch : -ch) / Math.abs(tgt)) * 100));
    return h("div", { class: "gauge" },
      h("div", { class: "track fill", role: "img", "aria-label": `Change ${pct(ch)} of target ${pct(tgt)}` }, h("i", { class: "bar " + (tgt > 0 ? "up" : "dn"), style: `width:${fill}%` })),
      h("div", { class: "glabels" }, h("span", {}, "Now ", h("b", { class: tone(ch) }, pct(ch))), h("span", {}, "Target ", h("b", {}, pct(tgt)))),
      h("p", { class: "note" }, a.reference_value ? `Measured from ${inr(a.reference_value)} (${a.reference_period === "PREV_CLOSE" ? "previous close" : "price when saved"})` : "No reference price available yet."));
  }
  const level = a.alert_type === "DAY_HIGH" ? a.day_high : a.day_low;
  return h("div", { class: "gauge" }, h("div", { class: "glabels" }, h("span", {}, "Now ", h("b", {}, inr(cur))),
    h("span", {}, a.alert_type === "DAY_HIGH" ? "Day high " : "Day low ", h("b", {}, level == null ? "not in feed" : inr(level)))),
    level == null ? h("p", { class: "note warn" }, "The data feed has no day high/low for this stock, so this alert is not evaluated.") : null);
}

function card(a: Alert): HTMLElement {
  const t = ALERT_TYPES[a.alert_type];
  const run = async (btn: HTMLButtonElement, fn: () => Promise<unknown>, msg: string) => {
    try { await busy(btn, fn); toast(msg, "ok"); await view(); } catch (e) { toast((e as Error).message, "err"); }
  };
  const act = (label: string, fn: (b: HTMLButtonElement) => void, cls = "") => { const b = h("button", { class: "mini " + cls }, label); b.addEventListener("click", () => fn(b)); return b; };
  const actions: HTMLElement[] = [];
  if (a.alert_status === "ACTIVE" || a.alert_status === "PAUSED") actions.push(act("Edit", () => void openEditor(a)));
  if (a.alert_status === "ACTIVE") actions.push(act("Pause", b => void run(b, () => api.pauseAlert(a.alert_id), "Alert paused")));
  if (a.alert_status === "PAUSED") actions.push(act("Resume", b => void run(b, () => api.resumeAlert(a.alert_id), "Alert resumed")));
  if (a.alert_status === "TRIGGERED" || a.alert_status === "EXPIRED") actions.push(act("Re-activate", b => void run(b, () => api.reactivateAlert(a.alert_id), "Alert re-activated")));
  actions.push(act("Delete", async b => {
    if (await confirmDialog("Delete alert?", `Delete “Alert me when ${a.condition_text}”? Its trigger history is removed; notifications you already received stay.`, "Delete", true))
      void run(b, () => api.deleteAlert(a.alert_id), "Alert deleted");
  }, "dn"));
  return h("article", { class: "acard s-" + a.alert_status.toLowerCase() },
    h("div", { class: "ahead" }, h("span", { class: "aicon t-" + a.alert_type.toLowerCase(), "aria-hidden": "true" }, t.icon),
      h("div", {}, h("b", {}, a.ticker), h("small", {}, a.company_name)), statusPill(a.alert_status)),
    h("p", { class: "cond" }, "Alert me when " + a.condition_text),
    a.description ? h("p", { class: "desc" }, "“" + a.description + "”") : null,
    gauge(a),
    h("dl", { class: "meta" },
      h("dt", {}, "Created"), h("dd", {}, dateTime(a.created_at)),
      h("dt", {}, "Triggered"), h("dd", {}, a.triggered_at ? dateTime(a.triggered_at) : "—"),
      h("dt", {}, "Price as of"), h("dd", { class: a.price_stale ? "stale" : "" }, a.price_time ? dateTime(a.price_time) + (a.price_stale ? " (stale, not evaluated)" : "") : "—"),
      a.expires_at ? [h("dt", {}, "Expires"), h("dd", {}, dateTime(a.expires_at))] : null,
      h("dt", {}, "Notify"), h("dd", {}, a.notification_preference === "IN_APP" ? "In-app" : "In-app + browser")),
    h("div", { class: "afoot" }, actions));
}

function history(): HTMLElement {
  const rows = st.data!.trigger_history;
  return h("div", { class: "card" }, h("h2", {}, "Trigger history"),
    rows.length ? h("div", { class: "scroll" }, h("table", { class: "tbl" },
      h("thead", {}, h("tr", {}, ["Triggered", "Company", "Alert type", "Trigger price", "Price before", "Quote time"].map((t, i) => h("th", { scope: "col", class: i === 3 || i === 4 ? "r" : "" }, t)))),
      h("tbody", {}, rows.map(r => h("tr", {}, h("td", {}, dateTime(r.triggered_at)), h("td", {}, h("b", {}, r.ticker), " ", h("span", { class: "sub" }, r.company_name)),
        h("td", {}, ALERT_TYPES[r.alert_type].label), h("td", { class: "r" }, inr(r.trigger_price)), h("td", { class: "r" }, inr(r.previous_price)), h("td", {}, dateTime(r.quote_time)))))))
      : h("p", { class: "note" }, "No alert has triggered yet."));
}

// ------------------------------------------------------------ create / edit
/** Client-side checks before calling the API (the backend validates again). */
export function validateAlertForm(v: { companyId: number | null; type: AlertType; target: string; dir: 1 | -1 }): { ok: boolean; message: string | null; payloadTarget: number | null } {
  if (!v.companyId) return { ok: false, message: "Choose a stock.", payloadTarget: null };
  if (v.type === "DAY_HIGH" || v.type === "DAY_LOW") return { ok: true, message: null, payloadTarget: null };
  const n = Number(v.target);
  if (v.target.trim() === "" || Number.isNaN(n)) return { ok: false, message: v.type === "PCT_CHANGE" ? "Enter a percentage." : "Enter a target price.", payloadTarget: null };
  if (n <= 0) return { ok: false, message: v.type === "PCT_CHANGE" ? "Percentage must be greater than zero (choose rise or fall above)." : "Target price must be greater than zero.", payloadTarget: null };
  if (v.type === "PCT_CHANGE" && n > 100) return { ok: false, message: "Percentage can be at most 100.", payloadTarget: null };
  return { ok: true, message: null, payloadTarget: v.type === "PCT_CHANGE" ? v.dir * n : n };
}

async function openEditor(existing?: Alert) {
  try { market.quotes = await api.quotes(); } catch { /* cached */ }
  const editing = !!existing;
  const v = { type: (existing?.alert_type ?? "PRICE_ABOVE") as AlertType, dir: (existing?.alert_type === "PCT_CHANGE" && (existing.target_value ?? 0) < 0 ? -1 : 1) as 1 | -1, touched: false };
  let quote: Quote | undefined = existing ? market.quoteOf(existing.company_id) : undefined;
  const picker = companyPicker({ value: existing?.company_id ?? null, onPick: (_c, q) => { quote = q; update(); } });
  const typeCards = (Object.keys(ALERT_TYPES) as AlertType[]).map(k => h("button", { type: "button", class: "tcard", dataset: { k }, onclick: () => { v.type = k; update(); } },
    h("span", { class: "aicon t-" + k.toLowerCase(), "aria-hidden": "true" }, ALERT_TYPES[k].icon), h("b", {}, ALERT_TYPES[k].label)));
  const target = h("input", { type: "number", step: "0.01", min: "0", inputmode: "decimal", value: existing?.target_value != null ? String(Math.abs(existing.target_value)) : "", oninput: () => { v.touched = true; update(); } });
  const dirSel = h("select", { "aria-label": "Direction", onchange: (e: Event) => { v.dir = Number((e.target as HTMLSelectElement).value) as 1 | -1; update(); } }, h("option", { value: "1" }, "Rises by"), h("option", { value: "-1" }, "Falls by"));
  dirSel.value = String(v.dir);
  const refSel = h("select", { onchange: () => update() }, h("option", { value: "PREV_CLOSE" }, "Previous trading day's close (resets daily)"), h("option", { value: "SINCE_CREATED" }, "Price when this alert is saved"));
  refSel.value = existing?.reference_period === "SINCE_CREATED" ? "SINCE_CREATED" : "PREV_CLOSE";
  const desc = h("input", { maxlength: 200, placeholder: "e.g. Book profit on the November lot", value: existing?.description ?? "" });
  const pref = h("select", { onchange: () => update() }, h("option", { value: "IN_APP" }, "In-app notification centre"), h("option", { value: "IN_APP_AND_BROWSER" }, "In-app + browser pop-up"));
  pref.value = existing?.notification_preference ?? "IN_APP";
  const prefNote = h("span", {});
  const targetRow = h("div", { class: "row2" });
  const refRow = field("Reference price", refSel, "The % change is measured from this price.");
  const valMsg = h("p", { class: "fieldmsg", role: "alert" });
  const preview = h("div", { class: "preview", "aria-live": "polite" });
  const err = formError();
  const submit = h("button", { class: "btn", type: "submit" }, editing ? "Save changes" : "Create alert");

  function update() {
    typeCards.forEach(c => { const on = c.dataset.k === v.type; c.classList.toggle("on", on); c.setAttribute("aria-pressed", String(on)); });
    const isPct = v.type === "PCT_CHANGE", isPrice = v.type === "PRICE_ABOVE" || v.type === "PRICE_BELOW";
    mount(targetRow, isPrice ? field("Target price (₹)", target) : null, isPct ? [field("Direction", dirSel), field("Threshold (%)", target)] : null);
    refRow.hidden = !isPct;
    target.placeholder = isPct ? "e.g. 3" : "e.g. 3500";
    prefNote.textContent = pref.value === "IN_APP_AND_BROWSER" && (!("Notification" in window) || Notification.permission !== "granted")
      ? "Pop-ups also need to be switched on in the notification centre (bell icon)." : "";
    const company = picker.get();
    const check = validateAlertForm({ companyId: company?.company_id ?? null, type: v.type, target: target.value, dir: v.dir });
    valMsg.textContent = v.touched || company ? (check.message ?? "") : "";
    valMsg.hidden = !valMsg.textContent;
    const tk = company?.ticker ?? "the stock", cur = quote?.current_price ?? null, n = Number(target.value);
    let sentence = "", warn = "";
    if (v.type === "PRICE_ABOVE") { sentence = `Alert me when ${tk} rises to or above ${n > 0 ? inr(n) : "₹…"}.`; if (cur != null && n > 0 && cur >= n) warn = `${tk} is already at ${inr(cur)}, above this target. The alert fires only after the price drops below ${inr(n)} and crosses back up.`; }
    if (v.type === "PRICE_BELOW") { sentence = `Alert me when ${tk} falls to or below ${n > 0 ? inr(n) : "₹…"}.`; if (cur != null && n > 0 && cur <= n) warn = `${tk} is already at ${inr(cur)}, below this target. The alert fires only after the price rises above ${inr(n)} and falls back.`; }
    if (isPct) sentence = `Alert me when ${tk} ${v.dir > 0 ? "rises" : "falls"} ${n > 0 ? n : "…"}% from ${refSel.value === "PREV_CLOSE" ? "the previous trading day's close" : "its price when this alert is saved" + (cur != null ? ` (${inr(cur)} now)` : "")}.`;
    if (v.type === "DAY_HIGH") { sentence = `Alert me when ${tk} sets a new intraday high (at most once per trading day).`; if (quote && quote.day_high == null) warn = "This stock has no day-high data in the feed, so the alert would not be evaluated."; }
    if (v.type === "DAY_LOW") { sentence = `Alert me when ${tk} sets a new intraday low (at most once per trading day).`; if (quote && quote.day_low == null) warn = "This stock has no day-low data in the feed, so the alert would not be evaluated."; }
    mount(preview, h("span", { class: "plabel" }, "Preview"), h("p", {}, sentence), h("small", {}, ALERT_TYPES[v.type].help),
      quote ? h("small", {}, `Latest stored price: ${inr(quote.current_price)} · ${ago(quote.last_updated)}`) : null,
      warn ? h("p", { class: "inlinebanner warn" }, warn) : null);
    submit.disabled = !check.ok;
  }
  const form = h("form", { class: "stack", onsubmit: async (e: Event) => {
    e.preventDefault(); showError(err, null); v.touched = true;
    const company = picker.get();
    const check = validateAlertForm({ companyId: company?.company_id ?? null, type: v.type, target: target.value, dir: v.dir });
    if (!check.ok || !company) { update(); return; }
    const payload: AlertInput = { company_id: company.company_id, alert_type: v.type, target_value: check.payloadTarget, description: desc.value.trim() || null,
      notification_preference: pref.value as AlertInput["notification_preference"], ...(v.type === "PCT_CHANGE" ? { reference_period: refSel.value as "PREV_CLOSE" | "SINCE_CREATED" } : {}) };
    try {
      const saved = await busy(submit, () => (editing ? api.updateAlert(existing!.alert_id, payload) : api.createAlert(payload)));
      m.close();
      toast(`${editing ? "Alert updated" : "Alert created"}: ${saved.condition_text}`, "ok");
      if (!editing) st.filter = "ACTIVE";
      await view();
    } catch (ex) { showError(err, ex); }
  } },
    field("Stock", picker),
    h("div", { class: "field" }, h("span", {}, "Alert type"), h("div", { class: "tcards", role: "group", "aria-label": "Alert type" }, typeCards)),
    targetRow, refRow, valMsg, field("Description (optional)", desc), field("Notify me by", pref, prefNote), preview, err,
    h("div", { class: "mfoot" }, h("button", { type: "button", class: "ghost", onclick: () => m.close() }, "Cancel"), submit));
  const m = openModal(editing ? "Edit alert" : "Create a price alert", form, { wide: true });
  update();
  if (!existing) setTimeout(() => picker.input.focus());
}

export function initAlerts() {
  register("alerts", () => void view());
  session.onChange(() => { st.data = null; });
}
