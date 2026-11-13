// Smart Alerts dashboard + create/edit modal. Evaluation happens on the server
// after each market-data update; this view only shows and manages alerts.
const Alerts = (() => {
  const TYPES = {
    PRICE_ABOVE: { icon: "▲", label: "Price rises above", help: "Fires once when the price moves from below your target to at or above it." },
    PRICE_BELOW: { icon: "▼", label: "Price falls below", help: "Fires once when the price moves from above your target to at or below it." },
    PCT_CHANGE: { icon: "%", label: "Percentage move", help: "Fires once when the % change from the reference price crosses your threshold." },
    DAY_HIGH: { icon: "⤒", label: "New day high", help: "Fires at most once per trading day when the stock makes a new intraday high. Needs day-high data from the feed." },
    DAY_LOW: { icon: "⤓", label: "New day low", help: "Fires at most once per trading day when the stock makes a new intraday low. Needs day-low data from the feed." },
  };
  const st = { data: null, filter: "ACTIVE", q: "" };

  async function view() {
    const box = $("#alertsRoot");
    if (!requireSignIn(box, "Smart Alerts")) return;
    if (!st.data) box.replaceChildren(h("div", { class: "sk" }), h("div", { class: "sk" }));
    try { st.data = await Api.alerts(); } catch (e) { box.replaceChildren(h("div", { class: "inlinebanner" }, "Could not load alerts: " + e.message)); return; }
    draw();
  }

  function draw() {
    const box = $("#alertsRoot"), d = st.data, c = d.counts;
    const kpi = (key, label, cls) => h("button", { class: "kpi kbtn" + (st.filter === key ? " on" : ""), onclick: () => { st.filter = key; draw(); } },
      h("span", {}, label), h("b", { class: cls }, num(c[key])));
    const search = h("input", { type: "search", placeholder: "Filter by company", value: st.q, "aria-label": "Filter alerts",
      oninput: e => { st.q = e.target.value.trim().toLowerCase(); drawGrid(); } });
    const grid = h("div", { class: "agrid" });
    function drawGrid() {
      const l = d.alerts.filter(a => (st.filter === "ALL" || a.alert_status === st.filter) &&
        (!st.q || a.ticker.toLowerCase().includes(st.q) || a.company_name.toLowerCase().includes(st.q)));
      grid.replaceChildren(...(l.length ? l.map(card) : [emptyState(
        d.alerts.length ? `No ${st.filter === "ALL" ? "" : st.filter.toLowerCase() + " "}alerts` : "No alerts yet",
        d.alerts.length ? "" : "Create an alert and MarketPulse will check it every time new prices are stored.",
        !d.alerts.length && h("button", { class: "btn", onclick: () => openEditor() }, "Create your first alert"))]));
    }
    drawGrid();
    box.replaceChildren(
      h("div", { class: "kpis" }, kpi("ACTIVE", "Active alerts", "ac"), kpi("TRIGGERED", "Triggered", "up"), kpi("PAUSED", "Paused", "mut"), kpi("EXPIRED", "Expired", "mut")),
      h("div", { class: "card" },
        h("div", { class: "bar" }, h("div", { class: "chips" }, [["ALL", "All"], ["ACTIVE", "Active"], ["TRIGGERED", "Triggered"], ["PAUSED", "Paused"], ["EXPIRED", "Expired"]]
          .map(([k, l]) => h("button", { class: "chip" + (st.filter === k ? " on" : ""), "aria-pressed": st.filter === k, onclick: () => { st.filter = k; draw(); } }, l))),
          h("div", { class: "ctl" }, search, h("button", { class: "btn", onclick: () => openEditor() }, "+ New alert"))),
        grid),
      history());
  }

  function gauge(a) {
    const cur = a.current_price;
    if (a.alert_type === "PRICE_ABOVE" || a.alert_type === "PRICE_BELOW") {
      if (cur == null) return h("p", { class: "note" }, "No price stored yet.");
      const tgt = a.target_value, lo = Math.min(cur, tgt) * 0.97, hi = Math.max(cur, tgt) * 1.03;
      const pos = v => ((v - lo) / (hi - lo) * 100).toFixed(1) + "%";
      const reached = a.alert_type === "PRICE_ABOVE" ? cur >= tgt : cur <= tgt;
      const gap = Math.abs(tgt - cur);
      return h("div", { class: "gauge" },
        h("div", { class: "track" }, h("i", { class: "tgt", style: `left:${pos(tgt)}`, title: "Target " + inr(tgt) }), h("i", { class: "cur " + (reached ? "hit" : ""), style: `left:${pos(cur)}`, title: "Now " + inr(cur) })),
        h("div", { class: "glabels" }, h("span", {}, "Now ", h("b", {}, inr(cur))), h("span", {}, "Target ", h("b", {}, inr(tgt)))),
        h("p", { class: "note" }, reached ? (a.alert_status === "ACTIVE" ? "Already past the target; fires only on a fresh crossing." : "Target reached.")
          : `${inr(gap)} (${(gap / cur * 100).toFixed(2)}%) to go`));
    }
    if (a.alert_type === "PCT_CHANGE") {
      const ch = a.current_change_pct, tgt = a.target_value;
      const fill = ch == null ? 0 : Math.max(0, Math.min(100, (tgt > 0 ? ch : -ch) / Math.abs(tgt) * 100));
      return h("div", { class: "gauge" },
        h("div", { class: "track fill" }, h("i", { class: "bar " + (tgt > 0 ? "up" : "dn"), style: `width:${fill}%` })),
        h("div", { class: "glabels" }, h("span", {}, "Now ", h("b", { class: tone(ch) }, pctTxt(ch))), h("span", {}, "Target ", h("b", {}, pctTxt(tgt)))),
        h("p", { class: "note" }, a.reference_value ? `Reference ${inr(a.reference_value)} (${a.reference_period === "PREV_CLOSE" ? "previous close" : "price when created"})` : "No reference price available yet."));
    }
    const hiLo = a.alert_type === "DAY_HIGH" ? a.day_high : a.day_low;
    return h("div", { class: "gauge" }, h("div", { class: "glabels" }, h("span", {}, "Now ", h("b", {}, inr(cur))),
      h("span", {}, a.alert_type === "DAY_HIGH" ? "Day high " : "Day low ", h("b", {}, hiLo == null ? "not in feed" : inr(hiLo)))),
      hiLo == null && h("p", { class: "note warn" }, "The data feed has no day high/low for this stock, so this alert is not evaluated."));
  }

  function card(a) {
    const t = TYPES[a.alert_type];
    const act = (label, fn, cls = "") => h("button", { class: "mini " + cls, onclick: fn }, label);
    const run = async (fn, msg) => { try { await fn(); toast(msg, "ok"); await view(); } catch (e) { toast(e.message, "err"); } };
    const actions = [];
    if (a.alert_status === "ACTIVE" || a.alert_status === "PAUSED") actions.push(act("Edit", () => openEditor(a)));
    if (a.alert_status === "ACTIVE") actions.push(act("Pause", () => run(() => Api.pauseAlert(a.alert_id), "Alert paused")));
    if (a.alert_status === "PAUSED") actions.push(act("Resume", () => run(() => Api.resumeAlert(a.alert_id), "Alert resumed")));
    if (a.alert_status === "TRIGGERED" || a.alert_status === "EXPIRED") actions.push(act("Re-activate", () => run(() => Api.updateAlert(a.alert_id, { alert_status: "ACTIVE" }), "Alert re-activated")));
    actions.push(act("Delete", async () => { if (await Modal.confirm("Delete alert?", `Delete the alert "${a.condition_text}"? Its trigger history is removed too; notifications you already received stay.`, "Delete", true)) run(() => Api.deleteAlert(a.alert_id), "Alert deleted"); }, "dn"));
    return h("article", { class: "acard s-" + a.alert_status.toLowerCase() },
      h("header", {}, h("span", { class: "aicon t-" + a.alert_type.toLowerCase(), "aria-hidden": "true" }, t.icon),
        h("div", {}, h("b", {}, a.ticker), h("small", {}, a.company_name)), statusPill(a.alert_status)),
      h("p", { class: "cond" }, "Alert me when " + a.condition_text),
      a.description && h("p", { class: "desc" }, "“" + a.description + "”"),
      gauge(a),
      h("dl", { class: "meta" },
        h("dt", {}, "Created"), h("dd", {}, dt(a.created_at)),
        h("dt", {}, "Triggered"), h("dd", {}, a.triggered_at ? dt(a.triggered_at) : "—"),
        h("dt", {}, "Price as of"), h("dd", { class: a.price_stale ? "stale" : "" }, a.price_time ? dt(a.price_time) + (a.price_stale ? " (stale, not evaluated)" : "") : "—"),
        a.expires_at && [h("dt", {}, "Expires"), h("dd", {}, dt(a.expires_at))],
        h("dt", {}, "Notify"), h("dd", {}, a.notification_preference === "IN_APP" ? "In-app" : "In-app + browser")),
      h("footer", {}, actions));
  }

  function history() {
    const rows = st.data.trigger_history;
    return h("div", { class: "card" }, h("h2", {}, "Triggered alert history"),
      rows.length ? h("div", { class: "scroll" }, h("table", { class: "tbl" },
        h("thead", {}, h("tr", {}, ["Triggered", "Company", "Condition", "Trigger price", "Price before", "Quote time"].map((t, i) => h("th", { class: i >= 3 && i <= 4 ? "r" : "" }, t)))),
        h("tbody", {}, rows.map(r => h("tr", {}, h("td", {}, dt(r.triggered_at)), h("td", {}, h("b", {}, r.ticker), " ", h("span", { class: "sub" }, r.company_name)),
          h("td", {}, TYPES[r.alert_type].label), h("td", { class: "r" }, inr(r.trigger_price)), h("td", { class: "r" }, inr(r.previous_price)), h("td", {}, dt(r.quote_time)))))))
        : h("p", { class: "note" }, "No alert has triggered yet."));
  }

  // --------------------------------------------------------- create / edit
  async function openEditor(existing) {
    try { S.quotes = await Api.quotes(); } catch { /* cached */ }
    const editing = !!existing;
    const v = { company: null, quote: null, type: existing ? existing.alert_type : "PRICE_ABOVE",
      dir: existing && existing.alert_type === "PCT_CHANGE" && existing.target_value < 0 ? -1 : 1 };
    const picker = companyPicker({ value: existing && existing.company_id, onPick: (c, q) => { v.company = c; v.quote = q; update(); } });
    if (existing) { v.company = picker.get(); v.quote = S.quotes.find(q => q.company_id === existing.company_id); }
    const typeCards = Object.entries(TYPES).map(([k, t]) => h("button", { type: "button", class: "tcard", dataset: { k }, onclick: () => { v.type = k; update(); } },
      h("span", { class: "aicon t-" + k.toLowerCase() }, t.icon), h("b", {}, t.label)));
    const target = h("input", { type: "number", step: "0.01", min: "0", inputmode: "decimal", value: existing && existing.target_value != null ? Math.abs(existing.target_value) : "", oninput: () => update() });
    const dirSel = h("select", { "aria-label": "Direction", onchange: e => { v.dir = Number(e.target.value); update(); } }, h("option", { value: "1" }, "Rises by"), h("option", { value: "-1" }, "Falls by"));
    dirSel.value = String(v.dir);
    const refSel = h("select", { onchange: () => update() }, h("option", { value: "PREV_CLOSE" }, "Previous trading day's close (resets daily)"), h("option", { value: "SINCE_CREATED" }, "Price when this alert is saved"));
    refSel.value = existing && existing.reference_period === "SINCE_CREATED" ? "SINCE_CREATED" : "PREV_CLOSE";
    const desc = h("input", { maxlength: 200, placeholder: "e.g. Book profit on the November lot", value: existing && existing.description || "" });
    const pref = h("select", {}, h("option", { value: "IN_APP" }, "In-app notification centre"), h("option", { value: "IN_APP_AND_BROWSER" }, "In-app + browser notification"));
    pref.value = existing ? existing.notification_preference : "IN_APP";
    const prefNote = h("small", {});
    const targetRow = h("div", { class: "row2" });
    const refRow = field("Reference price", refSel, "The % change is measured from this price.");
    const preview = h("div", { class: "preview" });
    const err = formError();
    const submit = h("button", { class: "btn", type: "submit" }, editing ? "Save changes" : "Create alert");

    function payload() {
      const p = { company_id: v.company && v.company.company_id, alert_type: v.type, description: desc.value.trim() || null, notification_preference: pref.value };
      if (v.type === "PRICE_ABOVE" || v.type === "PRICE_BELOW") p.target_value = Number(target.value);
      if (v.type === "PCT_CHANGE") { p.target_value = v.dir * Number(target.value); p.reference_period = refSel.value; }
      return p;
    }
    function update() {
      typeCards.forEach(c => { const on = c.dataset.k === v.type; c.classList.toggle("on", on); c.setAttribute("aria-pressed", on); });
      const pct = v.type === "PCT_CHANGE", price = v.type === "PRICE_ABOVE" || v.type === "PRICE_BELOW";
      targetRow.replaceChildren();
      if (price) targetRow.append(field("Target price (₹)", target));
      if (pct) targetRow.append(field("Direction", dirSel), field("Threshold (%)", target));
      refRow.hidden = !pct;
      target.placeholder = pct ? "e.g. 3" : "e.g. 3500";
      prefNote.textContent = pref.value === "IN_APP_AND_BROWSER" && (!("Notification" in window) || Notification.permission !== "granted")
        ? "Browser pop-ups also need to be switched on in the notification centre (bell icon)." : "";
      const tk = v.company ? v.company.ticker : "the stock", cur = v.quote ? Number(v.quote.current_price) : null, n = Number(target.value);
      let sentence = "", warn = "";
      if (v.type === "PRICE_ABOVE") { sentence = `Alert me when ${tk} rises to or above ${n ? inr(n) : "₹…"}.`; if (cur != null && n && cur >= n) warn = `${tk} is already at ${inr(cur)}, above this target. The alert fires only after the price drops below ${inr(n)} and crosses back up.`; }
      if (v.type === "PRICE_BELOW") { sentence = `Alert me when ${tk} falls to or below ${n ? inr(n) : "₹…"}.`; if (cur != null && n && cur <= n) warn = `${tk} is already at ${inr(cur)}, below this target. The alert fires only after the price rises above ${inr(n)} and falls back.`; }
      if (pct) sentence = `Alert me when ${tk} ${v.dir > 0 ? "rises" : "falls"} ${n || "…"}% from ${refSel.value === "PREV_CLOSE" ? "the previous trading day's close" : "its price when this alert is saved" + (cur != null ? ` (${inr(cur)} now)` : "")}.`;
      if (v.type === "DAY_HIGH") { sentence = `Alert me when ${tk} makes a new intraday high (at most once per trading day).`; if (v.quote && v.quote.day_high == null) warn = "This stock has no day-high data in the feed, so the alert would not be evaluated."; }
      if (v.type === "DAY_LOW") { sentence = `Alert me when ${tk} makes a new intraday low (at most once per trading day).`; if (v.quote && v.quote.day_low == null) warn = "This stock has no day-low data in the feed, so the alert would not be evaluated."; }
      preview.replaceChildren(h("span", { class: "plabel" }, "Preview"), h("p", {}, sentence), h("small", {}, TYPES[v.type].help),
        v.quote && h("small", {}, `Latest stored price: ${inr(v.quote.current_price)} · ${ago(v.quote.last_updated)}`),
        warn && h("p", { class: "inlinebanner warn" }, warn));
      submit.disabled = !v.company || ((price || pct) && !(n > 0));
    }
    const form = h("form", { class: "stack", onsubmit: async e => {
      e.preventDefault(); showErr(err, null);
      try {
        await busy(submit, () => editing ? Api.updateAlert(existing.alert_id, payload()) : Api.createAlert(payload()));
        m.close(); toast(editing ? "Alert updated" : "Alert created", "ok");
        st.filter = editing ? st.filter : "ACTIVE"; await view();
      } catch (ex) { showErr(err, ex); }
    } },
      field("Company", picker),
      h("div", { class: "field" }, h("span", {}, "Alert type"), h("div", { class: "tcards", role: "group", "aria-label": "Alert type" }, typeCards)),
      targetRow, refRow, field("Description (optional)", desc), field("Notify me by", pref, prefNote), preview, err,
      h("div", { class: "mfoot" }, h("button", { type: "button", class: "ghost", onclick: () => m.close() }, "Cancel"), submit));
    pref.addEventListener("change", update);
    const m = Modal.open(editing ? "Edit alert" : "Create a price alert", form, { wide: true });
    update();
  }

  Auth.onChange(() => { st.data = null; if (S.view === "alerts") view(); });
  return { view, openEditor, refreshIfOpen: () => { if (S.view === "alerts" && Auth.user) view(); } };
})();
