// Shared UI helpers for the feature views (portfolio, alerts, arena).
// Relies on $, el, inr, num, dt from app.js. All text goes through textContent.

function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "class") e.className = v;
    else if (k.startsWith("on") && typeof v === "function") e.addEventListener(k.slice(2), v);
    else if (k === "dataset") Object.assign(e.dataset, v);
    else if (k === "style") e.style.cssText = v;
    else if (k === "value" || k === "checked" || k === "selected") e[k] = v;
    else e.setAttribute(k, v === true ? "" : v);
  }
  kids.flat(Infinity).forEach(c => { if (c != null && c !== false) e.append(c instanceof Node ? c : String(c)); });
  return e;
}

const sign = n => (n > 0 ? "+" : n < 0 ? "−" : "");
const money = n => (n == null || isNaN(n) ? "—" : sign(Number(n)) + inr(Math.abs(Number(n))));
const pctTxt = n => (n == null || isNaN(n) ? "—" : sign(Number(n)) + Math.abs(Number(n)).toFixed(2) + "%");
const tone = n => (n == null || isNaN(n) ? "" : n > 0 ? "up" : n < 0 ? "dn" : "flat");
const dateOnly = v => { if (!v) return "—"; const d = new Date(v); return isNaN(d) ? String(v) : d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }); };
const timeOnly = v => { if (!v) return "—"; const d = new Date(v); return isNaN(d) ? "" : d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }); };
const ago = v => {
  const s = (Date.now() - new Date(v).getTime()) / 1000;
  if (isNaN(s)) return "—";
  if (s < 60) return "just now";
  if (s < 3600) return Math.floor(s / 60) + " min ago";
  if (s < 86400) return Math.floor(s / 3600) + " h ago";
  return Math.floor(s / 86400) + " d ago";
};
const dur = sec => {
  sec = Math.max(0, Math.floor(sec));
  const d = Math.floor(sec / 86400), hr = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${hr}h` : hr ? `${hr}h ${m}m` : `${m}m`;
};
const pill = (text, cls = "") => h("span", { class: "pill " + cls }, text);
const statusPill = s => pill(({ OPEN: "Open", PARTIALLY_SOLD: "Partially sold", CLOSED: "Closed", ACTIVE: "Active", PAUSED: "Paused",
  TRIGGERED: "Triggered", EXPIRED: "Expired", UPCOMING: "Upcoming", COMPLETED: "Completed", CANCELLED: "Cancelled" })[s] || s, "st-" + String(s).toLowerCase());
const emptyState = (title, sub, action) => h("div", { class: "emptystate" }, h("b", {}, title), sub && h("p", {}, sub), action);

// ----- modal (native <dialog>: focus trap + Esc for free)
const Modal = {
  open(title, body, { wide = false, onClose } = {}) {
    let done = false;
    const finish = () => { if (done) return; done = true; if (d.open) d.close(); d.remove(); onClose && onClose(); };
    const close = finish;
    const d = h("dialog", { class: "modal" + (wide ? " wide" : ""), "aria-label": title },
      h("div", { class: "mhead" }, h("h2", {}, title), h("button", { class: "ghost x", "aria-label": "Close", onclick: close }, "✕")),
      h("div", { class: "mbody" }, body));
    d.addEventListener("close", finish);  // Esc key / form method=dialog
    d.addEventListener("click", e => { if (e.target === d) close(); });
    document.body.append(d);
    d.showModal();
    return { el: d, close };
  },
  confirm(title, message, okText = "Confirm", danger = false) {
    return new Promise(res => {
      let ok = false;
      const m = Modal.open(title, h("div", {}, h("p", { class: "mtext" }, message),
        h("div", { class: "mfoot" }, h("button", { class: "ghost", onclick: () => m.close() }, "Cancel"),
          h("button", { class: "btn" + (danger ? " danger" : ""), onclick: () => { ok = true; m.close(); } }, okText))),
        { onClose: () => res(ok) });
    });
  },
};

// ----- toasts
function toast(msg, kind = "info") {
  let box = $("#toasts");
  if (!box) { box = h("div", { id: "toasts", role: "status", "aria-live": "polite" }); document.body.append(box); }
  const t = h("div", { class: "toast " + kind }, msg);
  box.append(t);
  setTimeout(() => { t.classList.add("out"); setTimeout(() => t.remove(), 300); }, 4200);
}

// ----- form helpers
function field(label, input, hint) {
  return h("label", { class: "field" }, h("span", {}, label), input, hint && h("small", {}, hint));
}
function formError() { return h("p", { class: "formerr", role: "alert", hidden: true }); }
function showErr(node, e) { node.hidden = !e; node.textContent = e ? (e.message || String(e)) : ""; }
async function busy(btn, fn) {
  const t = btn.textContent; btn.disabled = true; btn.textContent = "Working…";
  try { return await fn(); } finally { btn.disabled = false; btn.textContent = t; }
}

// ----- company picker (search by name or ticker), uses S.companies / S.quotes from app.js
function companyPicker({ value, onPick, placeholder = "Search company or ticker" } = {}) {
  const wrap = h("div", { class: "picker" });
  const input = h("input", { type: "search", placeholder, autocomplete: "off", "aria-label": "Company", role: "combobox", "aria-expanded": "false" });
  const list = h("ul", { class: "plist", role: "listbox", hidden: true });
  let items = [], idx = -1, picked = null;
  const label = c => `${c.company_name} (${c.ticker})`;
  const quoteOf = id => S.quotes.find(q => String(q.company_id) === String(id));
  const set = c => { picked = c; input.value = c ? label(c) : ""; list.hidden = true; input.setAttribute("aria-expanded", "false"); onPick && onPick(c, quoteOf(c && c.company_id)); };
  const render = () => {
    const q = input.value.trim().toLowerCase();
    items = S.companies.filter(c => !q || c.company_name.toLowerCase().includes(q) || c.ticker.toLowerCase().includes(q)).slice(0, 8);
    list.replaceChildren(...items.map((c, i) => {
      const qt = quoteOf(c.company_id);
      return h("li", { role: "option", class: i === idx ? "on" : "", onmousedown: e => { e.preventDefault(); set(c); } },
        h("b", {}, c.ticker), h("span", {}, c.company_name), h("em", {}, qt ? inr(qt.current_price) : "no quote"));
    }));
    if (!items.length) list.append(h("li", { class: "none" }, "No matching company"));
    list.hidden = false; input.setAttribute("aria-expanded", "true");
  };
  input.addEventListener("input", () => { idx = -1; picked = null; onPick && onPick(null); render(); });
  input.addEventListener("focus", render);
  input.addEventListener("blur", () => setTimeout(() => { list.hidden = true; if (!picked) input.value = ""; }, 120));
  input.addEventListener("keydown", e => {
    if (e.key === "ArrowDown") { idx = Math.min(idx + 1, items.length - 1); render(); e.preventDefault(); }
    else if (e.key === "ArrowUp") { idx = Math.max(idx - 1, 0); render(); e.preventDefault(); }
    else if (e.key === "Enter" && items[idx]) { set(items[idx]); e.preventDefault(); }
  });
  wrap.append(input, list);
  if (value) { const c = S.companies.find(x => String(x.company_id) === String(value)); if (c) { picked = c; input.value = label(c); } }
  wrap.get = () => picked;
  wrap.set = id => set(S.companies.find(x => String(x.company_id) === String(id)) || null);
  return wrap;
}

// ----- tabs
function tabs(defs, onChange, initial) {
  const bar = h("div", { class: "tabs", role: "tablist" });
  const btns = defs.map(([key, label]) => h("button", { role: "tab", class: "tab", dataset: { k: key }, onclick: () => pick(key) }, label));
  bar.append(...btns);
  function pick(key) { btns.forEach(b => { const on = b.dataset.k === key; b.classList.toggle("on", on); b.setAttribute("aria-selected", on); }); onChange(key); }
  bar.pick = pick;
  setTimeout(() => pick(initial || defs[0][0]));
  return bar;
}
