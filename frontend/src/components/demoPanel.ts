// Mock-mode only: a clearly labelled panel to drive the demo (price moves, alert triggers, reset).
import { mockApi } from "../api";
import { $, h } from "../lib/dom";
import { inr } from "../lib/format";
import { session } from "../state/session";
import { companyPicker } from "./companyPicker";
import { confirmDialog, field, openModal, toast } from "./ui";

export function initDemoPanel(afterChange: () => void) {
  if (!mockApi) return;
  const demo = mockApi;
  const pillEl = $("#modepill");
  pillEl.hidden = false;
  pillEl.textContent = "DEMO MODE";
  pillEl.title = demo.label + ". Click for demo controls.";
  pillEl.addEventListener("click", open);

  function open() {
    const pick = companyPicker({ placeholder: "Stock to move" });
    const price = h("input", { type: "number", step: "0.01", min: "0.05", placeholder: "New price (₹)" });
    const out = h("p", { class: "note", "aria-live": "polite" });
    const done = (msg: string) => { out.textContent = msg; afterChange(); };
    const m = openModal("Demo controls", h("div", { class: "stack" },
      h("p", { class: "mtext" }, "These controls exist only in mock mode. They change the synthetic demo market stored in this browser; nothing is sent to a server."),
      h("div", { class: "demogrid" },
        h("button", { class: "btn", onclick: () => { const r = demo.tick(); done(`Prices moved. ${r.evaluated} alert(s) checked, ${r.triggered} triggered.`); } }, "Simulate a market update"),
        h("button", { class: "btn", disabled: !session.user, onclick: () => {
          const tk = demo.triggerNearestAlert();
          done(tk ? `Moved ${tk} across one of your price alerts. Check the bell.` : "You have no active price-above/below alert to trigger. Create one in Smart Alerts first.");
        } }, "Trigger one of my alerts")),
      h("form", { class: "row2 end", onsubmit: (e: Event) => {
        e.preventDefault();
        const c = pick.get(), p = Number(price.value);
        if (!c || !(p > 0)) { out.textContent = "Pick a stock and enter a price above zero."; return; }
        const r = demo.setPrice(c.company_id, p);
        done(`${c.ticker} set to ${inr(p)}. ${r.triggered} alert(s) triggered.`);
      } }, field("Set a price", pick), h("div", { class: "field" }, h("span", {}, "Price (₹)"), h("div", { class: "inline" }, price, h("button", { class: "ghost" }, "Apply")))),
      out,
      h("div", { class: "mfoot" }, h("button", { class: "linkbtn dn", onclick: async () => {
        if (!(await confirmDialog("Reset demo data?", "Restores the original demo trades, alerts and competitions in this browser and signs you out.", "Reset", true))) return;
        demo.reset(); m.close(); toast("Demo data reset", "ok"); await session.logout(); afterChange();
      } }, "Reset demo data"), h("button", { class: "btn", onclick: () => m.close() }, "Close"))), { wide: true });
  }
}
