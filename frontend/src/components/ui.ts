import { h, mount, type Child } from "../lib/dom";

const STATUS_LABEL: Record<string, string> = {
  OPEN: "Open", PARTIALLY_SOLD: "Partially sold", CLOSED: "Closed", ACTIVE: "Active", PAUSED: "Paused", TRIGGERED: "Triggered",
  EXPIRED: "Expired", UPCOMING: "Upcoming", COMPLETED: "Completed", CANCELLED: "Cancelled", BUY: "Buy", SELL: "Sell",
};
export const pill = (text: string, cls = "") => h("span", { class: `pill ${cls}` }, text);
export const statusPill = (s: string) => pill(STATUS_LABEL[s] ?? s, "st-" + s.toLowerCase());

export const emptyState = (title: string, sub?: string, action?: Child) =>
  h("div", { class: "emptystate" }, h("b", {}, title), sub ? h("p", {}, sub) : null, action);
export const skeleton = (rows = 2, tall = false) => h("div", { class: "skwrap", "aria-busy": "true", "aria-label": "Loading" },
  Array.from({ length: rows }, () => h("div", { class: tall ? "sk tall" : "sk" })));
export const errorBox = (message: string, retry?: () => void) =>
  h("div", { class: "inlinebanner", role: "alert" }, message, retry ? h("button", { class: "linkbtn", onclick: retry }, " Try again") : null);

export function field(label: string, input: Child, hint?: Child) {
  return h("label", { class: "field" }, h("span", {}, label), input, hint ? h("small", {}, hint) : null);
}
export function formError() { const p = h("p", { class: "formerr", role: "alert" }); p.hidden = true; return p; }
export function showError(node: HTMLElement, e: unknown) {
  node.hidden = !e;
  node.textContent = e ? (e instanceof Error ? e.message : String(e)) : "";
}
/** Disable a button and show progress while `fn` runs. */
export async function busy<T>(btn: HTMLButtonElement, fn: () => Promise<T>): Promise<T> {
  const text = btn.textContent; btn.disabled = true; btn.textContent = "Working…";
  try { return await fn(); } finally { btn.disabled = false; btn.textContent = text; }
}

// ----- toasts
export function toast(message: string, kind: "info" | "ok" | "err" | "warn" = "info") {
  let box = document.getElementById("toasts");
  if (!box) { box = h("div", { id: "toasts", role: "status", "aria-live": "polite" }); document.body.append(box); }
  const t = h("div", { class: `toast ${kind}` }, message);
  box.append(t);
  setTimeout(() => { t.classList.add("out"); setTimeout(() => t.remove(), 300); }, 4500);
}

// ----- modal (native <dialog>: focus trap and Esc built in)
export interface ModalHandle { el: HTMLDialogElement; close: () => void }
export function openModal(title: string, body: Child, opts: { wide?: boolean; onClose?: () => void; badge?: Child } = {}): ModalHandle {
  let done = false;
  const d = h("dialog", { class: "modal" + (opts.wide ? " wide" : ""), "aria-label": title });
  const close = () => { if (done) return; done = true; if (d.open) d.close(); d.remove(); opts.onClose?.(); };
  mount(d, h("div", { class: "mhead" }, h("h2", {}, title, opts.badge ?? null), h("button", { class: "ghost x", "aria-label": "Close", onclick: close }, "✕")),
    h("div", { class: "mbody" }, body));
  d.addEventListener("close", close);
  d.addEventListener("click", e => { if (e.target === d) close(); });
  document.body.append(d);
  d.showModal();
  return { el: d, close };
}
export function confirmDialog(title: string, message: Child, okText = "Confirm", danger = false): Promise<boolean> {
  return new Promise(resolve => {
    let ok = false;
    const m = openModal(title, h("div", {}, h("div", { class: "mtext" }, message),
      h("div", { class: "mfoot" }, h("button", { class: "ghost", onclick: () => m.close() }, "Cancel"),
        h("button", { class: "btn" + (danger ? " danger" : ""), onclick: () => { ok = true; m.close(); } }, okText))),
      { onClose: () => resolve(ok) });
  });
}

// ----- tabs
export function tabs<K extends string>(defs: Array<[K, string]>, onChange: (k: K) => void, initial?: K) {
  const bar = h("div", { class: "tabs", role: "tablist" });
  const btns = defs.map(([key, label]) => h("button", { role: "tab", class: "tab", dataset: { k: key }, onclick: () => pick(key) }, label));
  bar.append(...btns);
  function pick(key: K) {
    btns.forEach(b => { const on = b.dataset.k === key; b.classList.toggle("on", on); b.setAttribute("aria-selected", String(on)); });
    onChange(key);
  }
  queueMicrotask(() => pick(initial ?? defs[0][0]));
  return Object.assign(bar, { pick });
}

export function chips<V extends string>(defs: Array<[V, string]>, current: V, onPick: (v: V) => void, label?: string) {
  return h("div", { class: "chips", role: "group", "aria-label": label ?? null }, defs.map(([v, l]) =>
    h("button", { class: "chip" + (current === v ? " on" : ""), "aria-pressed": String(current === v), onclick: () => onPick(v) }, l)));
}
