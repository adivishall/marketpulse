import { h } from "../lib/dom";
import { inr } from "../lib/format";
import { market } from "../state/market";
import type { Company, Quote } from "../types/models";

export type CompanyPicker = HTMLDivElement & { get(): Company | null; set(id: number | null): void; input: HTMLInputElement };

/** Accessible combobox to search companies by name or ticker (uses the loaded market list). */
export function companyPicker(opts: { value?: number | null; onPick?: (c: Company | null, q: Quote | undefined) => void; placeholder?: string; id?: string } = {}): CompanyPicker {
  const listId = "pl" + Math.random().toString(36).slice(2, 8);
  const input = h("input", { type: "search", id: opts.id ?? null, placeholder: opts.placeholder ?? "Search company or ticker", autocomplete: "off", role: "combobox", "aria-expanded": "false", "aria-controls": listId, "aria-autocomplete": "list" });
  const list = h("ul", { class: "plist", role: "listbox", id: listId });
  list.hidden = true;
  let items: Company[] = [], idx = -1, picked: Company | null = null;
  const label = (c: Company) => `${c.company_name} (${c.ticker})`;
  const set = (c: Company | null) => {
    picked = c; input.value = c ? label(c) : ""; list.hidden = true; input.setAttribute("aria-expanded", "false");
    opts.onPick?.(c, c ? market.quoteOf(c.company_id) : undefined);
  };
  const render = () => {
    const q = input.value.trim().toLowerCase();
    items = market.companies.filter(c => !q || c.company_name.toLowerCase().includes(q) || c.ticker.toLowerCase().includes(q)).slice(0, 8);
    list.replaceChildren(...items.map((c, i) => {
      const qt = market.quoteOf(c.company_id);
      return h("li", { role: "option", "aria-selected": String(i === idx), class: i === idx ? "on" : "", onmousedown: (e: Event) => { e.preventDefault(); set(c); } },
        h("b", {}, c.ticker), h("span", {}, c.company_name), h("em", {}, qt ? inr(qt.current_price) : "no quote"));
    }));
    if (!items.length) list.append(h("li", { class: "none" }, "No matching company"));
    list.hidden = false; input.setAttribute("aria-expanded", "true");
  };
  input.addEventListener("input", () => { idx = -1; picked = null; opts.onPick?.(null, undefined); render(); });
  input.addEventListener("focus", render);
  input.addEventListener("blur", () => setTimeout(() => { list.hidden = true; input.setAttribute("aria-expanded", "false"); if (!picked) input.value = ""; }, 120));
  input.addEventListener("keydown", e => {
    if (e.key === "ArrowDown") { idx = Math.min(idx + 1, items.length - 1); render(); e.preventDefault(); }
    else if (e.key === "ArrowUp") { idx = Math.max(idx - 1, 0); render(); e.preventDefault(); }
    else if (e.key === "Enter" && items[idx]) { set(items[idx]); e.preventDefault(); }
    else if (e.key === "Escape") { list.hidden = true; }
  });
  const wrap = h("div", { class: "picker" }, input, list) as CompanyPicker;
  wrap.input = input;
  wrap.get = () => picked;
  wrap.set = id => set(market.companies.find(c => c.company_id === id) ?? null);
  if (opts.value != null) { const c = market.companies.find(x => x.company_id === opts.value); if (c) { picked = c; input.value = label(c); } }
  return wrap;
}
