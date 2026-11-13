// Trading Arena: discovery, competition detail (leaderboard, competition portfolio, rules),
// joining (button or invitation code) and admin-only creation.
// Every ranking number comes from the backend; nothing here is computed as authoritative.
import { api } from "../api";
import { $, h, mount, type Child } from "../lib/dom";
import { dateOnly, dateTime, duration, inr, money, num, pct, toLocalInput, tone } from "../lib/format";
import { session } from "../state/session";
import { go, register, route, setTitle } from "../router";
import { requireSignIn } from "../components/authUi";
import { busy, chips, confirmDialog, emptyState, errorBox, field, formError, openModal, pill, showError, skeleton, statusPill, tabs, toast } from "../components/ui";
import { portfolioPanel } from "./portfolio";
import type { Competition, CompetitionDetail, CompetitionInput, CompetitionList, CompetitionPortfolio, Leaderboard, LeaderboardEntry } from "../types/models";

type Browse = "ACTIVE" | "UPCOMING" | "COMPLETED";
type DetailTab = "board" | "portfolio" | "rules";
interface DetailState { id: number; c: CompetitionDetail; lb: Leaderboard; tab: DetailTab; panel: ReturnType<typeof portfolioPanel> | null; lbBox: HTMLElement }
const st = { list: null as CompetitionList | null, tab: "ACTIVE" as Browse, detail: null as DetailState | null, timer: 0 as number | ReturnType<typeof setInterval>, nav: 0 };

function timeText(c: Competition) {
  if (c.status === "UPCOMING") return "Starts in " + duration(c.seconds_to_start);
  if (c.status === "ACTIVE") return duration(c.seconds_remaining) + " left";
  if (c.status === "COMPLETED") return "Ended " + dateOnly(c.end_date);
  return "Cancelled";
}
const progress = (c: Competition) => h("div", { class: "prog", role: "progressbar", "aria-valuenow": c.progress_pct, "aria-valuemin": 0, "aria-valuemax": 100, "aria-label": "Competition progress" },
  h("i", { style: `width:${c.status === "UPCOMING" ? 0 : c.progress_pct}%` }));
const privatePill = () => pill("Private", "st-private");

// ------------------------------------------------------------ landing
async function view(sub?: string) {
  clearInterval(st.timer);
  const my = ++st.nav;
  const box = $("#arenaRoot");
  if (!requireSignIn(box, "the Trading Arena")) return;
  if (sub && /^\d+$/.test(sub)) return detail(Number(sub), my);
  if (!st.list) mount(box, skeleton(2, true));
  try {
    const list = await api.competitions();
    if (my !== st.nav) return;
    st.list = list;
  } catch (e) { if (my === st.nav) mount(box, errorBox("Could not load competitions: " + (e as Error).message, () => void view())); return; }
  drawList();
}

function drawList() {
  const box = $("#arenaRoot"), list = st.list!, all = list.competitions;
  const mine = all.filter(c => c.is_joined);
  const code = h("input", { placeholder: "Invitation code", maxlength: 20, "aria-label": "Invitation code", autocomplete: "off", required: true });
  const joinBtn = h("button", { class: "btn" }, "Join private");
  const counts: Record<Browse, number> = { ACTIVE: 0, UPCOMING: 0, COMPLETED: 0 };
  all.forEach(c => { if (c.status in counts) counts[c.status as Browse]++; });
  const shown = all.filter(c => c.status === st.tab);
  mount(box,
    h("section", { class: "arenahead card" },
      h("div", {}, h("h2", {}, "Trading Arena"), h("p", {}, "Compete with virtual money. Every competition gives you a separate competition portfolio with its own cash. ",
        h("b", {}, "Your personal portfolio (My Portfolio) is never used or changed."), " Ranked by return %.")),
      h("div", { class: "heroacts" },
        h("form", { class: "codeform", onsubmit: async (e: Event) => {
          e.preventDefault();
          try { const c = await busy(joinBtn, () => api.joinByInvitationCode(code.value.trim())); toast(`Joined ${c.competition_name}`, "ok"); st.list = null; go("arena/" + c.competition_id); }
          catch (ex) { toast((ex as Error).message, "err"); }
        } }, code, joinBtn),
        list.can_create ? h("button", { class: "ghost strong", onclick: openCreate }, "+ Create competition") : null)),
    h("h2", { class: "sect" }, "My competitions"),
    mine.length ? h("div", { class: "ccards" }, mine.map(compCard)) : h("p", { class: "note" }, "You haven't joined a competition yet. Pick one below or enter an invitation code."),
    h("div", { class: "bar sectbar" }, h("h2", { class: "sect" }, "Browse competitions"),
      chips<Browse>([["ACTIVE", `Active (${counts.ACTIVE})`], ["UPCOMING", `Upcoming (${counts.UPCOMING})`], ["COMPLETED", `Completed (${counts.COMPLETED})`]], st.tab, v => { st.tab = v; drawList(); }, "Competition status")),
    shown.length ? h("div", { class: "ccards" }, shown.map(compCard)) : emptyState(`No ${st.tab.toLowerCase()} competitions`, st.tab === "UPCOMING" && list.can_create ? "Create one to get people trading." : undefined));
}

function compCard(c: Competition) {
  const btn = c.is_joined ? h("button", { class: "btn", onclick: () => go("arena/" + c.competition_id) }, c.status === "ACTIVE" ? "Trade & leaderboard" : "View")
    : c.can_join ? h("button", { class: "btn", onclick: () => void join(c) }, "Join")
      : h("button", { class: "ghost", onclick: () => go("arena/" + c.competition_id) }, c.is_full ? "Full · view" : c.status === "COMPLETED" ? "Results" : "View");
  return h("article", { class: `ccard s-${c.status.toLowerCase()}${c.is_joined ? " joined" : ""}` },
    h("div", { class: "pills" }, statusPill(c.status), c.competition_type === "PRIVATE" ? privatePill() : null, c.is_joined ? pill("Joined", "st-joined") : null),
    h("h3", {}, h("a", { href: "#arena/" + c.competition_id }, c.competition_name)),
    c.description ? h("p", { class: "cdesc" }, c.description) : null,
    h("dl", { class: "cstats" },
      h("div", {}, h("dt", {}, "Starting capital"), h("dd", {}, inr(c.starting_balance))),
      h("div", {}, h("dt", {}, "Participants"), h("dd", {}, num(c.participant_count) + (c.max_participants ? " / " + num(c.max_participants) : ""))),
      h("div", {}, h("dt", {}, "Starts"), h("dd", {}, dateOnly(c.start_date))),
      h("div", {}, h("dt", {}, "Ends"), h("dd", {}, dateOnly(c.end_date)))),
    progress(c),
    h("div", { class: "cfoot" }, h("span", { class: "when" }, timeText(c)),
      c.my_rank != null ? h("span", { class: "myrank" }, `Rank #${c.my_rank} · `, h("b", { class: tone(c.my_return_pct) }, pct(c.my_return_pct))) : null, btn));
}

async function join(c: Competition, fromDetail = false) {
  let code: string | undefined;
  if (c.competition_type === "PRIVATE" && !c.is_creator) {
    code = await new Promise<string | undefined>(resolve => {
      const inp = h("input", { placeholder: "e.g. FINCLUB26", maxlength: 20, autocomplete: "off", required: true });
      let val: string | undefined;
      const m = openModal("Private competition", h("form", { class: "stack", onsubmit: (e: Event) => { e.preventDefault(); val = inp.value.trim() || undefined; m.close(); } },
        h("p", { class: "mtext" }, `Enter the invitation code for ${c.competition_name}.`), field("Invitation code", inp),
        h("div", { class: "mfoot" }, h("button", { class: "btn" }, "Join"))), { onClose: () => resolve(val) });
      setTimeout(() => inp.focus());
    });
    if (!code) return;
  } else {
    const ok = await confirmDialog(`Join ${c.competition_name}?`, h("div", {},
      h("p", {}, `You'll get a new competition portfolio with ${inr(c.starting_balance)} of virtual cash.`),
      h("p", {}, "Your personal portfolio is not used or changed, and money can't be moved between them."),
      h("p", {}, c.status === "UPCOMING" ? `Trading opens ${dateTime(c.start_date)}.` : "Trading is open now.")), "Join competition");
    if (!ok) return;
  }
  try {
    await api.joinCompetition(c.competition_id, code);
    toast(`You're in. Good luck in ${c.competition_name}!`, "ok");
    st.list = null;
    if (fromDetail) void view(String(c.competition_id)); else go("arena/" + c.competition_id);
  } catch (e) { toast((e as Error).message, "err"); }
}

// ------------------------------------------------------------ detail
async function detail(id: number, my: number) {
  const box = $("#arenaRoot");
  if (st.detail?.id !== id) mount(box, skeleton(3, true));
  let c: CompetitionDetail, lb: Leaderboard;
  try { [c, lb] = await Promise.all([api.competition(id), api.leaderboard(id)]); }
  catch (e) { if (my === st.nav) mount(box, backLink(), emptyState("Competition unavailable", (e as Error).message)); return; }
  if (my !== st.nav) return;
  const tab: DetailTab = st.detail?.id === id ? st.detail.tab : c.is_joined && c.status === "ACTIVE" ? "portfolio" : "board";
  const lbBox = h("div"), pfBox = h("div"), rulesBox = h("div"), content = h("div");
  st.detail = { id, c, lb, tab, panel: null, lbBox };
  setTitle(c.competition_name);
  const sections: Record<DetailTab, HTMLElement> = { board: lbBox, portfolio: pfBox, rules: rulesBox };
  const tb = tabs<DetailTab>([["board", "Leaderboard"], ["portfolio", "My competition portfolio"], ["rules", "Rules & participants"]], k => {
    st.detail!.tab = k; mount(content, sections[k]);
    if (k === "portfolio") mountPortfolio(pfBox);
  }, tab);
  drawBoard(lbBox); drawRules(rulesBox);
  mount(box, backLink(), header(c), h("div", { class: "card" }, tb, content));
  st.timer = setInterval(async () => {
    if (route.view !== "arena" || st.detail?.id !== id) { clearInterval(st.timer); return; }
    try { st.detail.lb = await api.leaderboard(id); drawBoard(st.detail.lbBox); } catch { /* keep the last board */ }
  }, 60000);
}

const backLink = () => h("a", { class: "back", href: "#arena" }, "← All competitions");

function header(c: CompetitionDetail) {
  const acts: Child[] = [];
  if (c.can_join) acts.push(h("button", { class: "btn", onclick: () => void join(c, true) }, "Join competition"));
  if (c.is_creator && c.competition_type === "PRIVATE") acts.push(h("button", { class: "ghost", onclick: async () => {
    if (!(await confirmDialog("New invitation code?", "The old code stops working. The new code is shown once; copy it and share it with your members.", "Generate"))) return;
    try { showCode((await api.regenerateInvitationCode(c.competition_id)).invitation_code); } catch (e) { toast((e as Error).message, "err"); }
  } }, "New invitation code"));
  return h("section", { class: "card chead s-" + c.status.toLowerCase() },
    h("div", { class: "chtop" }, h("div", {},
      h("div", { class: "pills" }, statusPill(c.status), c.competition_type === "PRIVATE" ? privatePill() : null, c.is_joined ? pill("Joined", "st-joined") : null, c.allow_late_join ? pill("Late joining allowed") : null),
      h("h2", { class: "cname" }, c.competition_name), c.description ? h("p", { class: "cdesc full" }, c.description) : null,
      h("small", { class: "sub" }, "Created by " + c.creator)), acts.length ? h("div", { class: "heroacts" }, acts) : null),
    h("dl", { class: "cstats wide" },
      h("div", {}, h("dt", {}, "Starting capital"), h("dd", {}, inr(c.starting_balance))),
      h("div", {}, h("dt", {}, "Participants"), h("dd", {}, num(c.participant_count) + (c.max_participants ? " / " + num(c.max_participants) : ""))),
      h("div", {}, h("dt", {}, "Starts"), h("dd", {}, dateTime(c.start_date))),
      h("div", {}, h("dt", {}, "Ends"), h("dd", {}, dateTime(c.end_date))),
      h("div", {}, h("dt", {}, "Time"), h("dd", {}, timeText(c)))),
    progress(c));
}

function drawBoard(box: HTMLElement) {
  const { lb, c } = st.detail!, me = session.user!.user_id, rows = lb.rows;
  if (!rows.length) { mount(box, emptyState("No participants yet", c.can_join ? "Be the first to join." : undefined)); return; }
  const top = rows.filter(r => r.rank != null && r.rank <= 3).slice(0, 3);
  const order = [top[1], top[0], top[2]].filter(Boolean) as LeaderboardEntry[];
  const medal = ["", "Gold", "Silver", "Bronze"];
  const flag = (r: LeaderboardEntry) => (r.stale_tickers.length || r.unpriced_tickers.length) ? h("span", { class: "stale", title:
    [r.stale_tickers.length ? "Stale price: " + r.stale_tickers.join(", ") : "", r.unpriced_tickers.length ? "No price, valued at cost: " + r.unpriced_tickers.join(", ") : ""].filter(Boolean).join(" · ") }, " ⚠") : null;
  const myRow = rows.find(r => r.user_id === me);
  mount(box,
    h("p", { class: "note" }, lb.final ? `Final standings, valued at the last stored prices at or before ${dateTime(c.end_date)}.`
      : `Live standings calculated by the server${lb.price_as_of ? " with prices as of " + dateTime(lb.price_as_of) : ""}. Updated ${dateTime(lb.computed_at)}.`),
    myRow ? h("div", { class: "mybanner" }, h("span", {}, "Your rank ", h("b", {}, myRow.rank ? `#${myRow.rank}` : "—"), ` of ${rows.filter(r => r.rank).length}`),
      h("span", {}, "Return ", h("b", { class: tone(myRow.return_pct) }, pct(myRow.return_pct))), h("span", {}, "Value ", h("b", {}, inr(myRow.portfolio_value)))) : null,
    h("ol", { class: "podium", "aria-label": "Top three" }, order.map(r => h("li", { class: `pod p${r.rank}${r.user_id === me ? " me" : ""}` },
      h("span", { class: "medal", "aria-label": `${medal[r.rank!]} medal, rank ${r.rank}` }, String(r.rank)),
      h("b", {}, r.username + (r.user_id === me ? " (you)" : "")), h("strong", { class: tone(r.return_pct) }, pct(r.return_pct)),
      h("small", {}, inr(r.portfolio_value)), h("div", { class: "step", "aria-hidden": "true" })))),
    h("div", { class: "scroll" }, h("table", { class: "tbl board" },
      h("thead", {}, h("tr", {}, ["Rank", "Trader", "Portfolio value", "Starting capital", "Profit / loss", "Return", "Trades"].map((t, i) => h("th", { scope: "col", class: i >= 2 ? "r" : "" }, t)))),
      h("tbody", {}, rows.map(r => h("tr", { class: (r.user_id === me ? "me" : "") + (r.rank && r.rank <= 3 ? " m" + r.rank : ""), "aria-current": r.user_id === me ? "true" : null },
        h("td", {}, r.rank ? h("span", { class: "rk" }, "#" + r.rank) : h("span", { class: "sub" }, r.participant_status.toLowerCase())),
        h("td", {}, h("b", {}, r.username), r.user_id === me ? h("span", { class: "you" }, "you") : null),
        h("td", { class: "r" }, inr(r.portfolio_value), flag(r)), h("td", { class: "r" }, inr(r.starting_capital)),
        h("td", { class: "r " + tone(r.profit_loss) }, money(r.profit_loss)), h("td", { class: "r " + tone(r.return_pct) }, h("b", {}, pct(r.return_pct))),
        h("td", { class: "r" }, num(r.trade_count))))))));
}

function drawRules(box: HTMLElement) {
  const { c, lb } = st.detail!;
  mount(box, h("div", { class: "two" },
    h("div", {}, h("h3", {}, "Rules"), h("ol", { class: "rules" }, c.rules.map(r => h("li", {}, r))),
      h("h3", {}, "Scoring"), h("p", { class: "formula" }, "Return % = " + c.scoring.formula), h("p", { class: "note" }, "Ties: " + c.scoring.tiebreak + ".")),
    h("div", {}, h("h3", {}, `Participants (${lb.rows.length})`), lb.rows.length ? h("ul", { class: "plist2" }, lb.rows.map(r => h("li", {},
      h("span", { class: "avatar sm", "aria-hidden": "true" }, r.username[0].toUpperCase()), h("b", {}, r.username), h("small", {}, "joined " + dateOnly(r.joined_at)))))
      : h("p", { class: "note" }, "Nobody has joined yet."))));
}

function mountPortfolio(box: HTMLElement) {
  const d = st.detail!, c = d.c;
  if (!c.is_joined) {
    mount(box, emptyState("Join to get a competition portfolio", `You'll start with ${inr(c.starting_balance)} of virtual cash, kept separate from your personal portfolio.`,
      c.can_join ? h("button", { class: "btn", onclick: () => void join(c, true) }, "Join competition") : null));
    return;
  }
  if (d.panel) { void d.panel.refresh(); return; }
  const note = c.status === "UPCOMING" ? h("div", { class: "inlinebanner warn" }, `Trading opens when the competition starts (${dateTime(c.start_date)}).`)
    : c.status === "COMPLETED" ? h("div", { class: "inlinebanner" }, "This competition has ended. The portfolio is read-only.") : null;
  d.panel = portfolioPanel({
    account: { kind: "competition", competitionId: c.competition_id, name: c.competition_name },
    accountLabel: c.competition_name,
    tradeBlocked: () => (c.status === "ACTIVE" ? null : c.status === "UPCOMING" ? "Trading opens when the competition starts." : "This competition has ended; trading is closed."),
    extraKpis: p => { const s = p as CompetitionPortfolio; return [["Return vs start", pct(s.return_pct), `start ${inr(s.starting_capital)}`, tone(s.return_pct)], ["Leaderboard rank", s.rank ? `#${s.rank}` : "—", `of ${s.participant_count}`]]; },
    onTraded: async () => { try { d.lb = await api.leaderboard(c.competition_id); drawBoard(d.lbBox); } catch { /* next refresh */ } },
  });
  mount(box, note, d.panel.el);
}

function showCode(code: string) {
  openModal("Invitation code", h("div", { class: "stack" },
    h("p", { class: "mtext" }, "Share this code with the people you want to invite. It's shown only now."),
    h("div", { class: "codebox" }, code),
    h("div", { class: "mfoot" }, h("button", { class: "btn", onclick: async () => {
      try { await navigator.clipboard.writeText(code); toast("Code copied", "ok"); } catch { toast("Copy failed; select the code and copy it manually.", "warn"); }
    } }, "Copy code"))));
}

// ------------------------------------------------------------ create (admin / creator only)
export function validateCompetitionForm(v: { name: string; balance: string; start: string; end: string; max: string; type: string; code: string }, now = new Date()): string | null {
  if (v.name.trim().length < 3 || v.name.trim().length > 80) return "Competition name must be 3–80 characters.";
  const b = Number(v.balance);
  if (!(b >= 1000 && b <= 10000000)) return "Starting balance must be between ₹1,000 and ₹1,00,00,000.";
  const s = new Date(v.start), e = new Date(v.end);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return "Enter a start and end date.";
  if (s.getTime() < now.getTime() - 5 * 60000) return "Start date cannot be in the past.";
  if (e <= s) return "End date must be after the start date.";
  if (v.max && !(Number(v.max) >= 2 && Number(v.max) <= 10000 && Number.isInteger(Number(v.max)))) return "Maximum participants must be a whole number from 2 to 10,000, or empty.";
  if (v.type === "PRIVATE" && v.code && !/^[A-Za-z0-9]{6,20}$/.test(v.code)) return "Invitation code must be 6–20 letters or digits.";
  return null;
}

function openCreate() {
  if (!st.list?.can_create) { toast("Only admins and competition creators can create competitions.", "warn"); return; }
  const s0 = new Date(); s0.setDate(s0.getDate() + 1); s0.setHours(9, 15, 0, 0);
  const e0 = new Date(s0); e0.setDate(e0.getDate() + 14); e0.setHours(15, 30, 0, 0);
  const name = h("input", { required: true, minlength: 3, maxlength: 80, placeholder: "e.g. Campus Bull Run" });
  const desc = h("textarea", { maxlength: 1000, rows: 3, placeholder: "What is this competition about?" });
  const bal = h("input", { type: "number", min: 1000, max: 10000000, step: 1000, value: "100000", required: true });
  const start = h("input", { type: "datetime-local", value: toLocalInput(s0), required: true });
  const end = h("input", { type: "datetime-local", value: toLocalInput(e0), required: true });
  const max = h("input", { type: "number", min: 2, max: 10000, placeholder: "No limit" });
  const type = h("select", {}, h("option", { value: "PUBLIC" }, "Public: anyone can find and join"), h("option", { value: "PRIVATE" }, "Private: invitation code required"));
  const code = h("input", { maxlength: 20, placeholder: "Leave blank to generate one", autocomplete: "off" });
  const codeRow = field("Invitation code", code, "6–20 letters or digits. Shown once after creation.");
  const late = h("input", { type: "checkbox" });
  const err = formError();
  const submit = h("button", { class: "btn", type: "submit" }, "Create competition");
  const sync = () => { codeRow.hidden = type.value !== "PRIVATE"; };
  type.addEventListener("change", sync);
  const form = h("form", { class: "stack", novalidate: true, onsubmit: async (e: Event) => {
    e.preventDefault(); showError(err, null);
    const problem = validateCompetitionForm({ name: name.value, balance: bal.value, start: start.value, end: end.value, max: max.value, type: type.value, code: code.value });
    if (problem) { showError(err, problem); return; }
    const body: CompetitionInput = { competition_name: name.value.trim(), description: desc.value.trim(), starting_balance: Number(bal.value),
      start_date: new Date(start.value).toISOString(), end_date: new Date(end.value).toISOString(), max_participants: max.value ? Number(max.value) : null,
      competition_type: type.value as CompetitionInput["competition_type"], invitation_code: type.value === "PRIVATE" ? code.value.trim() || null : null, allow_late_join: late.checked };
    try {
      const c = await busy(submit, () => api.createCompetition(body));
      m.close(); toast(`Created ${c.competition_name}`, "ok"); st.list = null;
      if (c.invitation_code) showCode(c.invitation_code);
      go("arena/" + c.competition_id);
    } catch (ex) { showError(err, ex); }
  } },
    field("Competition name", name), field("Description", desc),
    h("div", { class: "row2" }, field("Starting virtual balance (₹)", bal), field("Maximum participants", max, "Leave blank for no limit.")),
    h("div", { class: "row2" }, field("Start (your local time)", start), field("End (your local time)", end)),
    field("Visibility", type), codeRow,
    h("label", { class: "check" }, late, h("span", {}, "Allow people to join after it starts")),
    err, h("div", { class: "mfoot" }, h("button", { type: "button", class: "ghost", onclick: () => m.close() }, "Cancel"), submit));
  const m = openModal("Create a competition", form, { wide: true, badge: pill("Admin", "st-private") });
  sync();
}

export function initArena() {
  register("arena", sub => void view(sub));
  session.onChange(() => { st.list = null; st.detail = null; });
}
