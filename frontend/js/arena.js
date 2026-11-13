// Trading Arena: competition list, detail (leaderboard, competition portfolio, rules), create + join.
// Every number on the leaderboard comes from the backend; nothing is computed or trusted from here.
const Arena = (() => {
  const st = { list: null, tab: "ACTIVE", detail: null, timer: null, nav: 0 };  // nav: drops results of superseded requests

  function timeText(c) {
    if (c.status === "UPCOMING") return "Starts in " + dur(c.seconds_to_start);
    if (c.status === "ACTIVE") return dur(c.seconds_remaining) + " left";
    if (c.status === "COMPLETED") return "Ended " + dateOnly(c.end_date);
    return "Cancelled";
  }
  const progress = c => h("div", { class: "prog", role: "progressbar", "aria-valuenow": c.progress_pct, "aria-valuemin": 0, "aria-valuemax": 100, "aria-label": "Competition progress" },
    h("i", { style: `width:${c.status === "UPCOMING" ? 0 : c.progress_pct}%` }));

  // --------------------------------------------------------------- landing
  async function view(id) {
    clearInterval(st.timer);
    const my = ++st.nav;
    const box = $("#arenaRoot");
    if (!requireSignIn(box, "the Trading Arena")) return;
    if (id) return detail(id, my);
    if (!st.list) box.replaceChildren(h("div", { class: "sk tall" }));
    let list;
    try { list = await Api.competitions(); } catch (e) { if (my === st.nav) box.replaceChildren(h("div", { class: "inlinebanner" }, "Could not load competitions: " + e.message)); return; }
    if (my !== st.nav) return;
    st.list = list;
    drawList();
  }

  function drawList() {
    const box = $("#arenaRoot"), all = st.list.competitions;
    const mine = all.filter(c => c.is_joined);
    const code = h("input", { placeholder: "Invitation code", maxlength: 20, "aria-label": "Invitation code", autocomplete: "off" });
    const joinCode = h("form", { class: "codeform", onsubmit: async e => {
      e.preventDefault();
      if (!code.value.trim()) return;
      try { const c = await Api.joinByCode(code.value.trim()); toast(`Joined ${c.competition_name}`, "ok"); st.list = null; go(c.competition_id); }
      catch (ex) { toast(ex.message, "err"); }
    } }, code, h("button", { class: "btn" }, "Join private"));
    const counts = { ACTIVE: 0, UPCOMING: 0, COMPLETED: 0 };
    all.forEach(c => { if (counts[c.status] != null) counts[c.status]++; });
    const shown = all.filter(c => c.status === st.tab);
    box.replaceChildren(
      h("div", { class: "hero" },
        h("div", {}, h("h2", {}, "Trading Arena"), h("p", {}, "Compete with virtual money against classmates. Each competition gives you a fresh, separate portfolio; your personal portfolio is never touched. Ranked by return %.")),
        h("div", { class: "heroacts" }, joinCode, st.list.can_create && h("button", { class: "btn ghostish", onclick: openCreate }, "+ Create competition"))),
      h("h2", { class: "sect" }, "My competitions"),
      mine.length ? h("div", { class: "ccards" }, mine.map(compCard))
        : h("p", { class: "note" }, "You haven't joined a competition yet. Pick one below or enter an invitation code."),
      h("div", { class: "bar sectbar" }, h("h2", { class: "sect" }, "Browse"),
        h("div", { class: "chips" }, [["ACTIVE", "Active"], ["UPCOMING", "Upcoming"], ["COMPLETED", "Completed"]].map(([k, l]) =>
          h("button", { class: "chip" + (st.tab === k ? " on" : ""), "aria-pressed": st.tab === k, onclick: () => { st.tab = k; drawList(); } }, `${l} (${counts[k]})`)))),
      shown.length ? h("div", { class: "ccards" }, shown.map(compCard)) : emptyState(`No ${st.tab.toLowerCase()} competitions`, ""));
  }

  function compCard(c) {
    const btn = c.is_joined ? h("button", { class: "btn", onclick: () => go(c.competition_id) }, c.status === "ACTIVE" ? "Trade & leaderboard" : "View")
      : c.can_join ? h("button", { class: "btn", onclick: () => join(c) }, "JOIN")
        : h("button", { class: "ghost", onclick: () => go(c.competition_id) }, c.is_full ? "Full · view" : c.status === "COMPLETED" ? "Results" : "View");
    return h("article", { class: "ccard s-" + c.status.toLowerCase() + (c.is_joined ? " joined" : "") },
      h("header", {}, statusPill(c.status), c.competition_type === "PRIVATE" && pill("🔒 Private", "st-private"), c.is_joined && pill("Joined", "st-joined")),
      h("h3", {}, h("a", { href: "#arena/" + c.competition_id, onclick: e => { e.preventDefault(); go(c.competition_id); } }, c.competition_name)),
      c.description && h("p", { class: "cdesc" }, c.description),
      h("dl", { class: "cstats" },
        h("div", {}, h("dt", {}, "Starting capital"), h("dd", {}, inr(c.starting_balance))),
        h("div", {}, h("dt", {}, "Participants"), h("dd", {}, num(c.participant_count) + (c.max_participants ? " / " + num(c.max_participants) : ""))),
        h("div", {}, h("dt", {}, "Starts"), h("dd", {}, dateOnly(c.start_date))),
        h("div", {}, h("dt", {}, "Ends"), h("dd", {}, dateOnly(c.end_date)))),
      progress(c),
      h("div", { class: "cfoot" }, h("span", { class: "when" }, timeText(c)),
        c.my_rank != null && h("span", { class: "myrank" }, `Rank #${c.my_rank} · `, h("b", { class: tone(c.my_return_pct) }, pctTxt(c.my_return_pct))), btn));
  }

  async function join(c, fromDetail) {
    let code;
    if (c.competition_type === "PRIVATE" && !c.is_creator) {
      code = await new Promise(res => {
        const inp = h("input", { placeholder: "e.g. FINCLUB26", maxlength: 20, autocomplete: "off" });
        let val = null;
        const m = Modal.open("Private competition", h("form", { class: "stack", onsubmit: e => { e.preventDefault(); val = inp.value.trim(); m.close(); } },
          h("p", { class: "mtext" }, `Enter the invitation code for ${c.competition_name}.`), field("Invitation code", inp),
          h("div", { class: "mfoot" }, h("button", { class: "btn" }, "Join"))), { onClose: () => res(val) });
        setTimeout(() => inp.focus());
      });
      if (!code) return;
    } else {
      const ok = await Modal.confirm(`Join ${c.competition_name}?`,
        `You'll get a separate competition portfolio with ${inr(c.starting_balance)} of virtual cash. Your personal portfolio is not affected. ` +
        (c.status === "UPCOMING" ? `Trading opens ${dt(c.start_date)}.` : "Trading is open now."), "Join competition");
      if (!ok) return;
    }
    try { await Api.joinCompetition(c.competition_id, code); toast(`You're in! Good luck in ${c.competition_name}.`, "ok"); st.list = null; fromDetail ? view(c.competition_id) : go(c.competition_id); }
    catch (e) { toast(e.message, "err"); }
  }

  function go(id) { location.hash = "arena/" + id; }

  // --------------------------------------------------------------- detail
  async function detail(id, my = ++st.nav) {
    const box = $("#arenaRoot");
    if (!st.detail || st.detail.id !== String(id)) box.replaceChildren(h("div", { class: "sk tall" }));
    let c, lb;
    try { [c, lb] = await Promise.all([Api.competition(id), Api.leaderboard(id)]); }
    catch (e) { if (my === st.nav) box.replaceChildren(backLink(), emptyState("Competition unavailable", e.message)); return; }
    if (my !== st.nav) return;
    const prevTab = st.detail && st.detail.id === String(id) ? st.detail.tab : (c.is_joined && c.status === "ACTIVE" ? "portfolio" : "board");
    st.detail = { id: String(id), c, lb, tab: prevTab, panel: null, lbBox: null };
    $("#title").textContent = c.competition_name;
    const lbBox = h("div"), pfBox = h("div"), rulesBox = h("div");
    st.detail.lbBox = lbBox;
    const sections = { board: lbBox, portfolio: pfBox, rules: rulesBox };
    const content = h("div");
    const tb = tabs([["board", "Leaderboard"], ["portfolio", "My Competition Portfolio"], ["rules", "Rules & participants"]], k => {
      st.detail.tab = k; content.replaceChildren(sections[k]);
      if (k === "portfolio") mountPortfolio(pfBox);
    }, prevTab);
    drawBoard(lbBox); drawRules(rulesBox);
    box.replaceChildren(backLink(), header(c), h("div", { class: "card" }, tb, content));
    st.timer = setInterval(async () => {
      if (S.view !== "arena" || !st.detail || st.detail.id !== String(id)) return clearInterval(st.timer);
      try { st.detail.lb = await Api.leaderboard(id); drawBoard(lbBox); } catch { /* keep last */ }
    }, 60000);
  }

  const backLink = () => h("a", { class: "back", href: "#arena", onclick: e => { e.preventDefault(); location.hash = "arena"; } }, "← All competitions");

  function header(c) {
    const acts = [];
    if (c.can_join) acts.push(h("button", { class: "btn", onclick: () => join(c, true) }, "JOIN"));
    if (c.is_creator && c.competition_type === "PRIVATE") acts.push(h("button", { class: "ghost", onclick: async () => {
      if (!await Modal.confirm("New invitation code?", "The old code will stop working. The new code is shown once; copy it and share it with your members.", "Generate")) return;
      try { const r = await Api.regenerateCode(c.competition_id); showCode(r.invitation_code); } catch (e) { toast(e.message, "err"); }
    } }, "New invitation code"));
    return h("div", { class: "card chead s-" + c.status.toLowerCase() },
      h("div", { class: "chtop" }, h("div", {},
        h("div", { class: "pills" }, statusPill(c.status), c.competition_type === "PRIVATE" && pill("🔒 Private", "st-private"), c.is_joined && pill("Joined", "st-joined"), c.allow_late_join && pill("Late joining allowed", "")),
        h("h2", { class: "cname" }, c.competition_name), c.description && h("p", { class: "cdesc" }, c.description),
        h("small", { class: "sub" }, "Created by " + c.creator)), h("div", { class: "heroacts" }, acts)),
      h("dl", { class: "cstats wide" },
        h("div", {}, h("dt", {}, "Starting capital"), h("dd", {}, inr(c.starting_balance))),
        h("div", {}, h("dt", {}, "Participants"), h("dd", {}, num(c.participant_count) + (c.max_participants ? " / " + num(c.max_participants) : ""))),
        h("div", {}, h("dt", {}, "Starts"), h("dd", {}, dt(c.start_date))),
        h("div", {}, h("dt", {}, "Ends"), h("dd", {}, dt(c.end_date))),
        h("div", {}, h("dt", {}, "Time"), h("dd", {}, timeText(c)))),
      progress(c));
  }

  function drawBoard(box) {
    const { lb, c } = st.detail, me = Auth.user.user_id;
    const rows = lb.rows;
    if (!rows.length) { box.replaceChildren(emptyState("No participants yet", c.can_join ? "Be the first to join." : "")); return; }
    const top = rows.filter(r => r.rank != null && r.rank <= 3).slice(0, 3);
    const order = [top[1], top[0], top[2]].filter(Boolean);
    const podium = h("div", { class: "podium" }, order.map(r => h("div", { class: `pod p${r.rank}` + (r.user_id === me ? " me" : "") },
      h("span", { class: "medal", "aria-label": ["", "Gold", "Silver", "Bronze"][r.rank] + " medal" }, String(r.rank)),
      h("b", {}, r.username + (r.user_id === me ? " (you)" : "")), h("strong", { class: tone(r.return_pct) }, pctTxt(r.return_pct)),
      h("small", {}, inr(r.portfolio_value)), h("div", { class: "step" }))));
    const flag = r => !(r.stale_tickers.length || r.unpriced_tickers.length) ? null : h("span", { class: "stale", title:
      [r.stale_tickers.length && "Stale price: " + r.stale_tickers.join(", "), r.unpriced_tickers.length && "No price, valued at cost: " + r.unpriced_tickers.join(", ")].filter(Boolean).join(" · ") }, " ⚠");
    const medalCls = r => r.rank && r.rank <= 3 ? " m" + r.rank : "";
    const myRow = rows.find(r => r.user_id === me);
    box.replaceChildren(...[
      h("p", { class: "note" }, lb.final ? `Final standings. Holdings valued at the last stored price at or before ${dt(c.end_date)}.`
        : `Live standings from the server. Holdings valued at the latest stored prices${lb.price_as_of ? " (as of " + dt(lb.price_as_of) + ")" : ""}. Updated ${dt(lb.computed_at)}.`),
      myRow && h("div", { class: "mybanner" }, myRow.rank ? h("span", {}, "Your rank ", h("b", {}, `#${myRow.rank}`), ` of ${rows.filter(r => r.rank).length}`) : "You are not ranked",
        h("span", {}, "Return ", h("b", { class: tone(myRow.return_pct) }, pctTxt(myRow.return_pct))), h("span", {}, "Value ", h("b", {}, inr(myRow.portfolio_value)))),
      podium,
      h("div", { class: "scroll" }, h("table", { class: "tbl board" },
        h("thead", {}, h("tr", {}, ["Rank", "Trader", "Portfolio value", "Starting capital", "Profit / loss", "Return", "Trades"].map((t, i) => h("th", { class: i >= 2 ? "r" : "" }, t)))),
        h("tbody", {}, rows.map(r => h("tr", { class: (r.user_id === me ? "me" : "") + medalCls(r) },
          h("td", {}, r.rank ? h("span", { class: "rk" }, "#" + r.rank) : h("span", { class: "sub" }, r.participant_status.toLowerCase())),
          h("td", {}, h("b", {}, r.username), r.user_id === me && h("span", { class: "you" }, "you")),
          h("td", { class: "r" }, inr(r.portfolio_value), flag(r)), h("td", { class: "r" }, inr(r.starting_capital)),
          h("td", { class: "r " + tone(r.profit_loss) }, money(r.profit_loss)), h("td", { class: "r " + tone(r.return_pct) }, h("b", {}, pctTxt(r.return_pct))),
          h("td", { class: "r" }, num(r.trade_count)))))))].filter(Boolean));
  }

  function drawRules(box) {
    const { c, lb } = st.detail;
    box.replaceChildren(h("div", { class: "two" },
      h("div", {}, h("h3", {}, "Rules"), h("ol", { class: "rules" }, c.rules.map(r => h("li", {}, r))),
        h("h3", {}, "Scoring"), h("p", { class: "formula" }, "Return % = " + c.scoring.formula), h("p", { class: "note" }, "Ties: " + c.scoring.tiebreak + ".")),
      h("div", {}, h("h3", {}, `Participants (${lb.rows.length})`), h("ul", { class: "plist2" }, lb.rows.map(r => h("li", {},
        h("span", { class: "avatar sm", "aria-hidden": "true" }, r.username[0].toUpperCase()), h("b", {}, r.username), h("small", {}, "joined " + dateOnly(r.joined_at))))))));
  }

  function mountPortfolio(box) {
    const d = st.detail, c = d.c;
    if (!c.is_joined) {
      box.replaceChildren(emptyState("Join to get your competition portfolio", `You'll start with ${inr(c.starting_balance)} of virtual cash, separate from your personal portfolio.`,
        c.can_join && h("button", { class: "btn", onclick: () => join(c, true) }, "JOIN")));
      return;
    }
    if (d.panel) { d.panel.refresh(); return; }
    const note = c.status === "UPCOMING" ? h("div", { class: "inlinebanner warn" }, `Trading opens when the competition starts (${dt(c.start_date)}).`)
      : c.status === "COMPLETED" ? h("div", { class: "inlinebanner" }, "This competition has ended. Your portfolio is read-only.") : null;
    d.panel = Portfolio.panel(Accounts.competition(c.competition_id), {
      tradeBlocked: () => c.status === "ACTIVE" ? null : c.status === "UPCOMING" ? "Trading opens when the competition starts." : "This competition has ended; trading is closed.",
      ticketTitle: "Trade in " + c.competition_name,
      ticketNote: "Uses your competition cash only. Your personal portfolio is not affected.",
      extraKpis: s => [["Return vs start", pctTxt(s.return_pct), `start ${inr(s.starting_capital)}`, tone(s.return_pct)],
        ["Leaderboard rank", s.rank ? `#${s.rank}` : "—", `of ${s.participant_count}`]],
      onTraded: async () => { try { d.lb = await Api.leaderboard(c.competition_id); drawBoard(d.lbBox); } catch { /* next poll */ } },
    });
    box.replaceChildren(...[note, d.panel.el].filter(Boolean));
  }

  function showCode(code) {
    Modal.open("Invitation code", h("div", { class: "stack" },
      h("p", { class: "mtext" }, "Share this code with the people you want to invite. It is shown only now; MarketPulse stores only a hash of it."),
      h("div", { class: "codebox" }, code),
      h("div", { class: "mfoot" }, h("button", { class: "btn", onclick: async () => { try { await navigator.clipboard.writeText(code); toast("Code copied", "ok"); } catch { toast("Copy failed; select the code and copy it manually.", "warn"); } } }, "Copy code"))));
  }

  // --------------------------------------------------------------- create
  function openCreate() {
    const pad = n => String(n).padStart(2, "0");
    const local = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const s0 = new Date(); s0.setDate(s0.getDate() + 1); s0.setHours(9, 15, 0, 0);
    const e0 = new Date(s0); e0.setDate(e0.getDate() + 14); e0.setHours(15, 30, 0, 0);
    const name = h("input", { required: true, minlength: 3, maxlength: 80, placeholder: "e.g. Campus Bull Run" });
    const desc = h("textarea", { maxlength: 1000, rows: 3, placeholder: "What is this competition about?" });
    const bal = h("input", { type: "number", min: 1000, max: 10000000, step: 1000, value: 100000, required: true });
    const start = h("input", { type: "datetime-local", value: local(s0), required: true });
    const end = h("input", { type: "datetime-local", value: local(e0), required: true });
    const max = h("input", { type: "number", min: 2, max: 10000, placeholder: "No limit" });
    const type = h("select", {}, h("option", { value: "PUBLIC" }, "Public: anyone can find and join"), h("option", { value: "PRIVATE" }, "Private: invitation code required"));
    const code = h("input", { maxlength: 20, placeholder: "Leave blank to generate one", autocomplete: "off" });
    const codeRow = field("Invitation code", code, "6–20 letters or digits. Shown once after creation.");
    const late = h("input", { type: "checkbox" });
    const err = formError();
    const submit = h("button", { class: "btn", type: "submit" }, "Create competition");
    const sync = () => { codeRow.hidden = type.value !== "PRIVATE"; };
    type.addEventListener("change", sync);
    const form = h("form", { class: "stack", onsubmit: async e => {
      e.preventDefault(); showErr(err, null);
      const body = { competition_name: name.value.trim(), description: desc.value.trim(), starting_balance: Number(bal.value),
        start_date: new Date(start.value).toISOString(), end_date: new Date(end.value).toISOString(),
        max_participants: max.value ? Number(max.value) : null, competition_type: type.value,
        invitation_code: type.value === "PRIVATE" ? code.value.trim() || null : null, allow_late_join: late.checked };
      try {
        const c = await busy(submit, () => Api.createCompetition(body));
        m.close(); toast(`Created ${c.competition_name}`, "ok"); st.list = null;
        if (c.invitation_code) showCode(c.invitation_code);
        go(c.competition_id);
      } catch (ex) { showErr(err, ex); }
    } },
      field("Competition name", name), field("Description", desc),
      h("div", { class: "row2" }, field("Starting virtual balance (₹)", bal), field("Maximum participants", max, "Leave blank for no limit.")),
      h("div", { class: "row2" }, field("Start (your local time)", start), field("End (your local time)", end)),
      field("Visibility", type), codeRow,
      h("label", { class: "check" }, late, h("span", {}, "Allow people to join after it starts")),
      err, h("div", { class: "mfoot" }, h("button", { type: "button", class: "ghost", onclick: () => m.close() }, "Cancel"), submit));
    const m = Modal.open("Create a competition", form, { wide: true });
    sync();
  }

  Auth.onChange(() => { st.list = null; st.detail = null; if (S.view === "arena") route(); });
  function route() { const m = location.hash.match(/^#arena\/(\d+)/); view(m ? m[1] : null); }
  return { view, route };
})();
