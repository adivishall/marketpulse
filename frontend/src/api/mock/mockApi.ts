/**
 * MOCK ADAPTER: in-browser demonstration of every API the backend serves.
 *
 * Purpose: let the frontend be developed, tested and demonstrated before the backend
 * exists. It keeps demo state in localStorage (key "mp_mock_state_v1") and simulates
 * a market feed with synthetic prices. Nothing here is real data, and none of its
 * calculations are authoritative: in live mode the backend owns pricing, FIFO,
 * alert evaluation and leaderboards. The UI shows a "DEMO" badge whenever this
 * adapter is active.
 */
import type {
  Alert, AlertInput, AlertStatus, AlertsResponse, AlertType, AllocationLine, AppNotification, AuthSession, Company,
  CompetitionDetail, CompetitionInput, CompetitionList, CompetitionPortfolio, CompetitionStatus, Holding, Leaderboard,
  LeaderboardEntry, LotDetail, LotStatus, LotsResponse, NotificationPreference, NotificationsResponse, Portfolio,
  PriceBar, PurchaseLot, Quote, ReferencePeriod, Role, Sector, Trade, TradePreview, TradeRequest, TradeResult, User,
  WatchlistItem,
} from "../../types/models";
import { estimateTradePreview } from "../../lib/fifoPreview";
import { pctOf, round2 } from "../../lib/money";
import type { AccountRef, MarketPulseApi } from "../contract";
import { ApiError } from "../errors";
import { DEMO_COMPANIES, DEMO_LABEL, DEMO_USERS, gauss, mulberry32 } from "./demoData";

const STORAGE_KEY = "mp_mock_state_v1";
const MAX_QUOTE_AGE_MIN = 30;
const IST_MS = 5.5 * 3600 * 1000;
const iso = (t: number) => new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z");
const sessionOf = (t: number) => new Date(t + IST_MS).toISOString().slice(0, 10);
function fail(status: number, code: string, message: string): never { throw new ApiError(message, status, code); }

// ---------------------------------------------------------------- state
interface MUser { user_id: number; username: string; password: string; roles: Role[] }
interface MQuote { current_price: number; open_price: number; day_high: number; day_low: number; volume: number; last_updated: number; prev_close: number }
interface MAccount { account_id: number; user_id: number; competition_id: number | null; cash: number }
interface MTx { transaction_id: number; account_id: number; company_id: number; side: "BUY" | "SELL"; quantity: number; price: number; total: number; time: number }
interface MLot { lot_id: number; account_id: number; company_id: number; buy_tx: number; price: number; orig: number; rem: number; ts: number; status: LotStatus }
interface MAlloc { allocation_id: number; sell_tx: number; lot_id: number; quantity: number; purchase_price: number; sell_price: number; cost: number; proceeds: number; pl: number; at: number }
interface MAlert {
  alert_id: number; user_id: number; company_id: number; alert_type: AlertType; target_value: number | null;
  reference_period: ReferencePeriod | null; reference_price: number | null; description: string | null; status: AlertStatus;
  pref: NotificationPreference; created_at: number; updated_at: number; expires_at: number | null; triggered_at: number | null;
  last_price: number | null; last_value: number | null; last_quote_time: number | null; last_session: string | null;
}
interface MTrigger { trigger_id: number; alert_id: number; key: string; trigger_price: number; previous_price: number | null; quote_time: number; triggered_at: number }
interface MNotif { notification_id: number; user_id: number; alert_id: number | null; trigger_id: number | null; title: string; message: string; is_read: boolean; created_at: number; browser_push: boolean }
interface MComp {
  competition_id: number; name: string; description: string; creator_user_id: number; starting_balance: number;
  start_date: number; end_date: number; max_participants: number | null; type: "PUBLIC" | "PRIVATE"; code: string | null;
  allow_late_join: boolean; created_at: number;
}
interface MPart { competition_id: number; user_id: number; joined_at: number; starting_balance: number }
interface MockState {
  v: 1; seq: Record<string, number>; currentUserId: number | null; users: MUser[]; quotes: Record<number, MQuote>;
  accounts: MAccount[]; txs: MTx[]; lots: MLot[]; allocs: MAlloc[]; alerts: MAlert[]; triggers: MTrigger[];
  notifs: MNotif[]; comps: MComp[]; parts: MPart[];
  /** added later; absent in demo data saved by older builds */
  watch?: Array<{ user_id: number; company_id: number; added_at: number }>;
}

/** localStorage when available (browser), in-memory otherwise (unit tests). */
export interface KeyValueStore { get(k: string): string | null; set(k: string, v: string): void; remove(k: string): void }
const memoryStore = (): KeyValueStore => { const m = new Map<string, string>(); return { get: k => m.get(k) ?? null, set: (k, v) => void m.set(k, v), remove: k => void m.delete(k) }; };
const browserStore = (): KeyValueStore => ({
  get: k => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
  remove: k => { try { localStorage.removeItem(k); } catch {} },
});

const COMPANIES: Company[] = DEMO_COMPANIES.map(([company_name, ticker, sector_name], i) => ({ company_id: i + 1, company_name, ticker, sector_name, exchange: "NSE" }));
const companyById = (id: number) => COMPANIES.find(c => c.company_id === Number(id));

/** Synthetic daily history ending yesterday at each company's reference price. */
function buildHistory(now: number): Record<number, PriceBar[]> {
  const out: Record<number, PriceBar[]> = {};
  DEMO_COMPANIES.forEach(([, , , ref], i) => {
    const rnd = mulberry32(1000 + i);
    const bars: PriceBar[] = [];
    let close = ref;
    let day = new Date(now - 86400000);
    while (bars.length < 260) {
      if (day.getDay() !== 0 && day.getDay() !== 6) {
        const open = close * (1 + gauss(rnd, 0.004));
        bars.push({ company_id: i + 1, trade_date: day.toISOString().slice(0, 10), open_price: round2(open), close_price: round2(close),
          high_price: round2(Math.max(open, close) * (1 + Math.abs(gauss(rnd, 0.006)))), low_price: round2(Math.min(open, close) * (1 - Math.abs(gauss(rnd, 0.006)))),
          volume: Math.floor(400000 + rnd() * 8000000) });
        close = close / (1 + gauss(rnd, 0.013) + 0.0004);
      }
      day = new Date(day.getTime() - 86400000);
    }
    out[i + 1] = bars; // newest first, like GET /api/stock-prices
  });
  return out;
}

// ---------------------------------------------------------------- adapter
export class MockApi implements MarketPulseApi {
  readonly mode = "mock" as const;
  private s!: MockState;
  private history: Record<number, PriceBar[]>;
  private rnd = mulberry32(Date.now() & 0xffff);
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly store: KeyValueStore = typeof localStorage !== "undefined" ? browserStore() : memoryStore(),
              private readonly opts: { latencyMs?: number; tickMs?: number; now?: () => number } = {}) {
    this.history = buildHistory(this.now());
    const saved = this.store.get(STORAGE_KEY);
    try { this.s = saved ? (JSON.parse(saved) as MockState) : this.seed(); } catch { this.s = this.seed(); }
    if (this.s.v !== 1) this.s = this.seed();
    // Bring quotes up to date after the tab was closed for a while (keeps them fresh).
    if (Object.values(this.s.quotes).some(q => this.now() - q.last_updated > 5 * 60000)) this.tick();
    if (opts.tickMs) this.timer = setInterval(() => this.tick(), opts.tickMs);
  }

  private now() { return this.opts.now ? this.opts.now() : Date.now(); }
  private save() { this.store.set(STORAGE_KEY, JSON.stringify(this.s)); }
  private id(kind: string) { this.s.seq[kind] = (this.s.seq[kind] ?? 0) + 1; return this.s.seq[kind]; }
  private async wait<T>(fn: () => T): Promise<T> {
    const ms = this.opts.latencyMs ?? 180;
    if (ms) await new Promise(r => setTimeout(r, ms));
    const out = fn();
    this.save();
    return structuredClone(out);
  }
  private currentUser(): MUser {
    const u = this.s.users.find(x => x.user_id === this.s.currentUserId);
    return u ?? fail(401, "AUTH_REQUIRED", "Please sign in.");
  }
  private publicUser(u: MUser): User { return { user_id: u.user_id, username: u.username, roles: [...u.roles] }; }

  // ============================================================ demo controls
  /** Simulated market update: move every price a little, then evaluate alerts (like the real updater). */
  tick(): { evaluated: number; triggered: number } {
    const now = this.now();
    for (const c of COMPANIES) {
      const q = this.s.quotes[c.company_id];
      this.writeQuote(c.company_id, q.current_price * (1 + gauss(this.rnd, 0.0035)), now);
    }
    const r = this.evaluateAlerts(now);
    this.save();
    return r;
  }
  /** Set one price (demo control) and evaluate alerts. */
  setPrice(companyId: number, price: number): { evaluated: number; triggered: number } {
    this.writeQuote(companyId, price, this.now());
    const r = this.evaluateAlerts(this.now());
    this.save();
    return r;
  }
  /** Push the price of the signed-in user's nearest price alert just past its target. */
  triggerNearestAlert(): string | null {
    const me = this.s.currentUserId;
    const a = this.s.alerts.find(x => x.user_id === me && x.status === "ACTIVE" && (x.alert_type === "PRICE_ABOVE" || x.alert_type === "PRICE_BELOW") && x.last_value != null);
    if (!a || a.target_value == null) return null;
    const cur = this.s.quotes[a.company_id].current_price;
    // make sure the baseline is on the "before" side, then cross
    if (a.alert_type === "PRICE_ABOVE" && cur >= a.target_value) this.setPrice(a.company_id, a.target_value * 0.995);
    if (a.alert_type === "PRICE_BELOW" && cur <= a.target_value) this.setPrice(a.company_id, a.target_value * 1.005);
    this.setPrice(a.company_id, a.target_value * (a.alert_type === "PRICE_ABOVE" ? 1.004 : 0.996));
    return companyById(a.company_id)?.ticker ?? null;
  }
  /** Demo sign-ins for the mock login screen. */
  demoAccounts() { return DEMO_USERS.slice(0, 2).map(({ username, password, note }) => ({ username, password, note })); }
  readonly label = DEMO_LABEL;
  reset(): void { this.store.remove(STORAGE_KEY); this.s = this.seed(); this.save(); }
  stop(): void { if (this.timer) clearInterval(this.timer); }

  private writeQuote(cid: number, price: number, t: number) {
    price = round2(Math.max(price, 0.05));
    const q = this.s.quotes[cid];
    const same = q && sessionOf(q.last_updated) === sessionOf(t);
    this.s.quotes[cid] = same
      ? { ...q, current_price: price, day_high: Math.max(q.day_high, price), day_low: Math.min(q.day_low, price), volume: q.volume + Math.floor(1000 + this.rnd() * 20000), last_updated: Math.max(t, q.last_updated + 1000) }
      : { current_price: price, open_price: price, day_high: price, day_low: price, volume: Math.floor(1000 + this.rnd() * 20000), last_updated: t, prev_close: q ? q.current_price : price };
  }
  private quote(cid: number): Quote {
    const c = companyById(cid) ?? fail(404, "UNKNOWN_COMPANY", "Unknown company.");
    const q = this.s.quotes[cid];
    return { ...c, current_price: q.current_price, open_price: q.open_price, day_high: q.day_high, day_low: q.day_low, volume: q.volume, last_updated: iso(q.last_updated) };
  }
  private fresh(cid: number, now = this.now()) { return now - this.s.quotes[cid].last_updated <= MAX_QUOTE_AGE_MIN * 60000; }

  // ============================================================ seed
  private seed(): MockState {
    const now = this.now();
    this.s = { v: 1, seq: {}, currentUserId: null, users: [], quotes: {}, accounts: [], txs: [], lots: [], allocs: [], alerts: [], triggers: [], notifs: [], comps: [], parts: [] };
    const ids: Record<string, number> = {};
    for (const u of DEMO_USERS) {
      const id = this.id("user");
      ids[u.username] = id;
      this.s.users.push({ user_id: id, username: u.username, password: u.password, roles: u.roles });
      this.s.accounts.push({ account_id: this.id("account"), user_id: id, competition_id: null, cash: 100000 });
    }
    const tk = (t: string) => COMPANIES.find(c => c.ticker === t)!.company_id;
    const day = (daysAgo: number, hourIst = 11) => { const d = new Date(now - daysAgo * 86400000); d.setUTCHours(0, 0, 0, 0); return d.getTime() + hourIst * 3600000 - IST_MS; };
    const histClose = (cid: number, t: number) => (this.history[cid].find(b => Date.parse(b.trade_date) <= t)?.close_price ?? DEMO_COMPANIES[cid - 1][3]);
    const buySell = (acct: number, t: string, side: "BUY" | "SELL", qty: number, when: number, price?: number) =>
      this.execute(acct, tk(t), side, qty, when, price ?? round2(histClose(tk(t), when) * (1 + gauss(this.rnd, 0.004))));
    // starting quotes = reference prices, a few minutes ago
    for (const c of COMPANIES) this.writeQuote(c.company_id, DEMO_COMPANIES[c.company_id - 1][3], now - 3 * 60000);
    for (const c of COMPANIES) this.s.quotes[c.company_id].prev_close = this.history[c.company_id][0].close_price ?? this.s.quotes[c.company_id].current_price;

    const personal = (u: string) => this.s.accounts.find(a => a.user_id === ids[u] && a.competition_id === null)!.account_id;
    const demo = personal("demo");
    buySell(demo, "TCS", "BUY", 5, day(9), 3500);
    buySell(demo, "TCS", "BUY", 3, day(7), 3600);
    buySell(demo, "TCS", "BUY", 2, day(5), 3450);
    buySell(demo, "INFY", "BUY", 10, day(30));
    buySell(demo, "INFY", "BUY", 8, day(20));
    buySell(demo, "INFY", "SELL", 12, day(6));
    buySell(demo, "RELIANCE", "BUY", 6, day(25));
    buySell(demo, "RELIANCE", "SELL", 6, day(4));
    buySell(demo, "HDFCBANK", "BUY", 4, day(15));
    buySell(demo, "ITC", "BUY", 40, day(12));
    buySell(demo, "SUNPHARMA", "BUY", 3, day(3));

    const comp = (name: string, description: string, bal: number, start: number, end: number, max: number | null, type: "PUBLIC" | "PRIVATE" = "PUBLIC", code: string | null = null, late = false) => {
      const id = this.id("competition");
      this.s.comps.push({ competition_id: id, name, description, creator_user_id: ids.admin, starting_balance: bal, start_date: start, end_date: end, max_participants: max, type, code, allow_late_join: late, created_at: start - 2 * 86400000 });
      return id;
    };
    const join = (cid: number, u: string, at: number) => {
      const c = this.s.comps.find(x => x.competition_id === cid)!;
      this.s.parts.push({ competition_id: cid, user_id: ids[u], joined_at: at, starting_balance: c.starting_balance });
      const aid = this.id("account");
      this.s.accounts.push({ account_id: aid, user_id: ids[u], competition_id: cid, cash: c.starting_balance });
      return aid;
    };
    const warm = comp("October Warm-up", "A two-week practice round for the finance club.", 50000, day(40, 9.25), day(26, 15.5), 20);
    [["demo", "TCS", 6], ["asha", "SBIN", 40], ["rohan", "TATAMOTORS", 50], ["meera", "ITC", 90], ["kabir", "WIPRO", 120]].forEach(([u, t, q]) =>
      buySell(join(warm, u as string, day(41)), t as string, "BUY", q as number, day(38)));
    const bull = comp("Campus Bull Run", "Open to every student. Biggest return in two weeks wins bragging rights.", 100000, day(4, 9.25), day(-10, 15.5), 50);
    const plays: Record<string, Array<[string, number]>> = { asha: [["TCS", 10], ["INFY", 20]], rohan: [["TATAMOTORS", 80], ["SBIN", 30]], meera: [["HINDUNILVR", 15], ["ITC", 60]], kabir: [["RELIANCE", 30], ["ONGC", 100]] };
    for (const [u, buys] of Object.entries(plays)) { const a = join(bull, u, day(5)); buys.forEach(([t, q]) => buySell(a, t, "BUY", q, day(3))); }
    const rohanBull = this.s.accounts.find(a => a.user_id === ids.rohan && a.competition_id === bull)!.account_id;
    buySell(rohanBull, "TATAMOTORS", "SELL", 30, day(1));
    const club = comp("Finance Club Private League", "Members only. Ask the club secretary for the code.", 200000, day(2, 9.25), day(-20, 15.5), 12, "PRIVATE", "FINCLUB26", true);
    const demoClub = join(club, "demo", day(2.5)); join(club, "meera", day(2.5));
    buySell(demoClub, "HDFCBANK", "BUY", 30, day(1)); buySell(demoClub, "HDFCBANK", "BUY", 20, day(0.5));
    comp("Diwali Dalal Street Sprint", "A one-week sprint starting soon. Join before the bell.", 50000, now + 2 * 86400000, now + 9 * 86400000, 100);
    // restore today's quotes (trades above moved them to historical prices)
    for (const c of COMPANIES) {
      this.writeQuote(c.company_id, DEMO_COMPANIES[c.company_id - 1][3], now - 3 * 60000);
      const q = this.s.quotes[c.company_id];
      q.prev_close = this.history[c.company_id][0].close_price ?? q.current_price;
      // a session open slightly away from the current price, so "change vs open" isn't flat in the demo
      q.open_price = round2(q.current_price * (1 + gauss(this.rnd, 0.009)));
      q.day_high = round2(Math.max(q.open_price, q.current_price) * (1 + Math.abs(gauss(this.rnd, 0.003))));
      q.day_low = round2(Math.min(q.open_price, q.current_price) * (1 - Math.abs(gauss(this.rnd, 0.003))));
    }

    // alerts for demo, plus one real crossing so the notification centre isn't empty
    this.s.watch = ["HDFCBANK", "ITC", "SUNPHARMA"].map((t, i) => ({ user_id: ids.demo, company_id: tk(t), added_at: now - (i + 1) * 3600000 }));
    this.s.currentUserId = ids.demo;
    const mk = (input: AlertInput) => this.createAlertSync(input, now - 2 * 60000);
    mk({ company_id: tk("TCS"), alert_type: "PRICE_ABOVE", target_value: 3600, description: "Book profit on the 12 Nov lot" });
    mk({ company_id: tk("INFY"), alert_type: "PRICE_BELOW", target_value: 1500 });
    mk({ company_id: tk("RELIANCE"), alert_type: "PCT_CHANGE", target_value: 3, reference_period: "PREV_CLOSE" });
    mk({ company_id: tk("SBIN"), alert_type: "DAY_HIGH" });
    const itc = mk({ company_id: tk("ITC"), alert_type: "PRICE_BELOW", target_value: 420 });
    itc.status = "PAUSED";
    mk({ company_id: tk("WIPRO"), alert_type: "PRICE_ABOVE", target_value: 300 });
    this.writeQuote(tk("WIPRO"), 301.4, now - 60000);
    this.evaluateAlerts(now - 60000);
    this.s.currentUserId = null;
    return this.s;
  }

  // ============================================================ trading engine (demo only)
  private execute(accountId: number, companyId: number, side: "BUY" | "SELL", quantity: number, at: number, price: number): TradeResult {
    const acct = this.s.accounts.find(a => a.account_id === accountId) ?? fail(404, "ACCOUNT_NOT_FOUND", "Portfolio not found.");
    const c = companyById(companyId) ?? fail(404, "UNKNOWN_COMPANY", "Choose a company from the list.");
    if (!Number.isInteger(quantity) || quantity <= 0 || quantity > 100000) fail(400, "INVALID_QUANTITY", "Quantity must be a whole number between 1 and 1,00,000.");
    const total = round2(price * quantity);
    const allocations: AllocationLine[] = [];
    const txId = this.id("tx");
    if (side === "BUY") {
      if (total > acct.cash) fail(400, "INSUFFICIENT_FUNDS", `This order needs ₹${total.toLocaleString("en-IN")} but only ₹${acct.cash.toLocaleString("en-IN")} cash is available.`);
      this.s.lots.push({ lot_id: this.id("lot"), account_id: accountId, company_id: companyId, buy_tx: txId, price, orig: quantity, rem: quantity, ts: at, status: "OPEN" });
      acct.cash = round2(acct.cash - total);
    } else {
      const open = this.s.lots.filter(l => l.account_id === accountId && l.company_id === companyId && l.rem > 0).sort((a, b) => a.ts - b.ts || a.lot_id - b.lot_id);
      const held = open.reduce((s, l) => s + l.rem, 0);
      if (held < quantity) fail(400, "INSUFFICIENT_SHARES", `You hold ${held} share(s) of ${c.ticker} but tried to sell ${quantity}.`);
      let left = quantity;
      for (const l of open) {
        if (!left) break;
        const take = Math.min(left, l.rem);
        l.rem -= take; l.status = l.rem === 0 ? "CLOSED" : "PARTIALLY_SOLD";
        const cost = round2(take * l.price), proceeds = round2(take * price);
        this.s.allocs.push({ allocation_id: this.id("alloc"), sell_tx: txId, lot_id: l.lot_id, quantity: take, purchase_price: l.price, sell_price: price, cost, proceeds, pl: round2(proceeds - cost), at });
        allocations.push({ lot_id: l.lot_id, purchase_timestamp: iso(l.ts), quantity: take, purchase_price: l.price, sell_price: price, cost_basis: cost, realized_pl: round2(proceeds - cost), remaining_quantity: l.rem, lot_status: l.status });
        left -= take;
      }
      acct.cash = round2(acct.cash + total);
    }
    this.s.txs.push({ transaction_id: txId, account_id: accountId, company_id: companyId, side, quantity, price, total, time: at });
    return { transaction_id: txId, transaction_type: side, company_id: companyId, ticker: c.ticker, quantity, price_per_share: price, total_amount: total,
      transaction_time: iso(at), cash_balance: acct.cash, realized_pl: side === "SELL" ? round2(allocations.reduce((s, a) => s + a.realized_pl, 0)) : null, allocations };
  }

  private compStatus(c: MComp, now = this.now()): CompetitionStatus {
    return now < c.start_date ? "UPCOMING" : now < c.end_date ? "ACTIVE" : "COMPLETED";
  }
  private accountFor(ref: AccountRef, forTrade = false): MAccount {
    const me = this.currentUser();
    if (ref.kind === "personal") return this.s.accounts.find(a => a.user_id === me.user_id && a.competition_id === null) ?? fail(404, "NO_PORTFOLIO", "You don't have a personal portfolio yet.");
    const c = this.s.comps.find(x => x.competition_id === ref.competitionId) ?? fail(404, "COMPETITION_NOT_FOUND", "Competition not found.");
    const a = this.s.accounts.find(x => x.user_id === me.user_id && x.competition_id === c.competition_id);
    if (!a) {
      if (c.type === "PRIVATE" && c.creator_user_id !== me.user_id) fail(404, "COMPETITION_NOT_FOUND", "Competition not found.");
      fail(403, "NOT_A_PARTICIPANT", "Join this competition to get a competition portfolio.");
    }
    if (forTrade) {
      const st = this.compStatus(c);
      if (st !== "ACTIVE") fail(409, "COMPETITION_NOT_ACTIVE", st === "UPCOMING" ? "Trading opens when the competition starts." : "This competition has ended; trading is closed.");
    }
    return a!;
  }

  private priceInfo(cid: number) {
    const q = this.s.quotes[cid];
    return { latest_price: q.current_price, price_time: iso(q.last_updated), price_stale: !this.fresh(cid), price_available: true };
  }

  private buildPortfolio(acct: MAccount): Portfolio {
    const open = this.s.lots.filter(l => l.account_id === acct.account_id && l.rem > 0);
    const byCo = new Map<number, { qty: number; cost: number }>();
    for (const l of open) { const e = byCo.get(l.company_id) ?? { qty: 0, cost: 0 }; e.qty += l.rem; e.cost += l.rem * l.price; byCo.set(l.company_id, e); }
    let invested = 0, mv = 0;
    const holdings: Holding[] = [...byCo.entries()].map(([cid, e]) => {
      const c = companyById(cid)!, p = this.priceInfo(cid);
      const cost = round2(e.cost), value = round2(e.qty * p.latest_price), pl = round2(value - cost);
      invested += cost; mv += value;
      return { company_id: cid, company_name: c.company_name, ticker: c.ticker, sector_name: c.sector_name, quantity: e.qty, average_buy_price: round2(cost / e.qty),
        invested: cost, market_value: value, unrealized_pl: pl, return_pct: pctOf(pl, cost), weight_pct: 0, ...p };
    }).sort((a, b) => a.company_name.localeCompare(b.company_name));
    holdings.forEach(h => { h.weight_pct = mv ? round2(((h.market_value ?? 0) / mv) * 100) : null; });
    return { cash_balance: acct.cash, holdings, invested: round2(invested), market_value: round2(mv), total_value: round2(acct.cash + mv),
      unrealized_pl: round2(mv - invested), realized_pl: this.realized(acct.account_id), valuation_has_stale_prices: holdings.some(h => h.price_stale) };
  }
  private realized(accountId: number) {
    const lotIds = new Set(this.s.lots.filter(l => l.account_id === accountId).map(l => l.lot_id));
    return round2(this.s.allocs.filter(a => lotIds.has(a.lot_id)).reduce((s, a) => s + a.pl, 0));
  }
  private lotView(l: MLot): PurchaseLot {
    const c = companyById(l.company_id)!, p = this.priceInfo(l.company_id);
    const allocs = this.s.allocs.filter(a => a.lot_id === l.lot_id);
    const realized = round2(allocs.reduce((s, a) => s + a.pl, 0)), soldCost = allocs.reduce((s, a) => s + a.cost, 0);
    const remCost = round2(l.rem * l.price), value = round2(l.rem * p.latest_price), unreal = round2(value - remCost);
    return { lot_id: l.lot_id, trade_id: l.lot_id, buy_transaction_id: l.buy_tx, company_id: l.company_id, company_name: c.company_name, ticker: c.ticker,
      purchase_timestamp: iso(l.ts), purchase_price: l.price, original_quantity: l.orig, remaining_quantity: l.rem, sold_quantity: l.orig - l.rem,
      original_amount: round2(l.orig * l.price), remaining_cost: remCost, current_value: l.rem ? value : 0, unrealized_pl: l.rem ? unreal : 0,
      return_pct: l.rem ? pctOf(unreal, remCost) : null, realized_pl: realized, realized_return_pct: soldCost ? pctOf(realized, soldCost) : null,
      lot_status: l.status, source: "TRADE", ...p };
  }

  // ============================================================ 1. auth
  login(username: string, password: string): Promise<AuthSession> {
    return this.wait(() => {
      const u = this.s.users.find(x => x.username === username.trim() && x.password === password) ?? fail(401, "INVALID_CREDENTIALS", "Incorrect username or password.");
      this.s.currentUserId = u.user_id;
      return { token: "mock-session", user: this.publicUser(u) };
    });
  }
  register(username: string, password: string): Promise<AuthSession> {
    return this.wait(() => {
      const name = username.trim();
      if (!/^[A-Za-z0-9_]{3,30}$/.test(name)) fail(400, "INVALID_USERNAME", "Username must be 3–30 letters, digits or underscores.");
      if (password.length < 8) fail(400, "WEAK_PASSWORD", "Password must be at least 8 characters.");
      if (this.s.users.some(x => x.username === name)) fail(409, "USERNAME_TAKEN", "That username is taken.");
      const u: MUser = { user_id: this.id("user"), username: name, password, roles: [] };
      this.s.users.push(u);
      this.s.accounts.push({ account_id: this.id("account"), user_id: u.user_id, competition_id: null, cash: 100000 });
      this.s.currentUserId = u.user_id;
      return { token: "mock-session", user: this.publicUser(u) };
    });
  }
  logout() { return this.wait(() => { this.s.currentUserId = null; }); }
  me() { return this.wait(() => this.publicUser(this.currentUser())); }

  // ============================================================ 2. market
  companies() { return this.wait(() => COMPANIES); }
  quotes() { return this.wait(() => COMPANIES.map(c => this.quote(c.company_id))); }
  sectors() {
    return this.wait((): Sector[] => {
      const m = new Map<string, number>();
      COMPANIES.forEach(c => m.set(c.sector_name!, (m.get(c.sector_name!) ?? 0) + 1));
      return [...m.entries()].map(([sector_name, company_count], i) => ({ sector_id: i + 1, sector_name, company_count }));
    });
  }
  company(id: number) { return this.wait(() => this.quote(id)); }
  priceHistory(id: number, limit: number) { return this.wait(() => (this.history[id] ?? []).slice(0, limit)); }
  historyRecordCount() { return this.wait(() => Object.values(this.history).reduce((s, b) => s + b.length, 0)); }

  // ============================================================ 3–6, 10. portfolios
  portfolio(ref: AccountRef) {
    return this.wait((): Portfolio | CompetitionPortfolio => {
      const acct = this.accountFor(ref);
      const p = this.buildPortfolio(acct);
      if (ref.kind === "personal") return p;
      const lb = this.leaderboardSync(ref.competitionId);
      const meRow = lb.rows.find(r => r.user_id === acct.user_id);
      const c = this.s.comps.find(x => x.competition_id === ref.competitionId)!;
      return { ...p, starting_capital: c.starting_balance, competition_status: this.compStatus(c), return_pct: meRow?.return_pct ?? null, rank: meRow?.rank ?? null, participant_count: lb.rows.length };
    });
  }
  previewTrade(ref: AccountRef, req: TradeRequest): Promise<TradePreview> {
    return this.wait(() => {
      const acct = this.accountFor(ref);
      return estimateTradePreview(req, { portfolio: this.buildPortfolio(acct), lots: this.s.lots.filter(l => l.account_id === acct.account_id).map(l => this.lotView(l)),
        quote: this.quote(req.company_id), maxQuoteAgeMinutes: MAX_QUOTE_AGE_MIN, now: new Date(this.now()) });
    });
  }
  placeTrade(ref: AccountRef, req: TradeRequest) {
    return this.wait(() => {
      const acct = this.accountFor(ref, true);
      const side = String(req.side).toUpperCase();
      if (side !== "BUY" && side !== "SELL") fail(400, "INVALID_SIDE", "side must be BUY or SELL.");
      if (!companyById(req.company_id)) fail(404, "UNKNOWN_COMPANY", "Choose a company from the list.");
      if (!this.fresh(req.company_id)) fail(409, "STALE_PRICE", "The latest price is too old. Trading is paused until it refreshes.");
      return this.execute(acct.account_id, req.company_id, side as "BUY" | "SELL", Number(req.quantity), this.now(), this.s.quotes[req.company_id].current_price);
    });
  }
  transactions(ref: AccountRef) {
    return this.wait((): Trade[] => {
      const acct = this.accountFor(ref);
      return this.s.txs.filter(t => t.account_id === acct.account_id).sort((a, b) => b.time - a.time || b.transaction_id - a.transaction_id).map(t => {
        const c = companyById(t.company_id)!;
        const pl = this.s.allocs.filter(a => a.sell_tx === t.transaction_id).reduce((s, a) => s + a.pl, 0);
        return { transaction_id: t.transaction_id, company_id: t.company_id, company_name: c.company_name, ticker: c.ticker, transaction_type: t.side, quantity: t.quantity,
          price_per_share: t.price, total_amount: t.total, transaction_time: iso(t.time), realized_pl: t.side === "SELL" ? round2(pl) : null };
      });
    });
  }
  lots(ref: AccountRef) {
    return this.wait((): LotsResponse => {
      const acct = this.accountFor(ref);
      const views = this.s.lots.filter(l => l.account_id === acct.account_id).sort((a, b) => b.ts - a.ts || b.lot_id - a.lot_id).map(l => this.lotView(l));
      const open = views.filter(v => v.lot_status !== "CLOSED"), ranked = open.filter(v => v.return_pct != null);
      const pick = (v?: PurchaseLot) => v ? { lot_id: v.lot_id, ticker: v.ticker, company_name: v.company_name, return_pct: v.return_pct, unrealized_pl: v.unrealized_pl } : null;
      const best = [...ranked].sort((a, b) => b.return_pct! - a.return_pct!)[0], worst = [...ranked].sort((a, b) => a.return_pct! - b.return_pct!)[0];
      return { accounting_method: "FIFO", lots: views, summary: {
        total_lots: views.length, open_trades: open.length, closed_trades: views.length - open.length,
        profitable_trades: open.filter(v => (v.unrealized_pl ?? 0) > 0).length, loss_making_trades: open.filter(v => (v.unrealized_pl ?? 0) < 0).length,
        best_trade: pick(best), worst_trade: pick(worst), total_realized_pl: this.realized(acct.account_id),
        total_unrealized_pl: round2(open.reduce((s, v) => s + (v.unrealized_pl ?? 0), 0)), has_stale_prices: open.some(v => v.price_stale) } };
    });
  }
  lot(ref: AccountRef, lotId: number) {
    return this.wait((): LotDetail => {
      const acct = this.accountFor(ref);
      const l = this.s.lots.find(x => x.lot_id === lotId && x.account_id === acct.account_id) ?? fail(404, "LOT_NOT_FOUND", "Trade not found in this portfolio.");
      const sale_allocations = this.s.allocs.filter(a => a.lot_id === l.lot_id).sort((a, b) => a.at - b.at).map(a => ({ allocation_id: a.allocation_id, sell_transaction_id: a.sell_tx, lot_id: a.lot_id,
        sold_at: iso(a.at), quantity: a.quantity, purchase_price: a.purchase_price, sell_price: a.sell_price, cost_basis: a.cost, proceeds: a.proceeds, realized_pl: a.pl }));
      return { ...this.lotView(l), sale_allocations };
    });
  }

  // ============================================================ 7. alerts
  private describe(a: MAlert): string {
    const t = companyById(a.company_id)!.ticker, v = a.target_value ?? 0, r = (n: number) => "₹" + n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    switch (a.alert_type) {
      case "PRICE_ABOVE": return `${t} rises to or above ${r(v)}`;
      case "PRICE_BELOW": return `${t} falls to or below ${r(v)}`;
      case "PCT_CHANGE": return `${t} ${v > 0 ? "rises" : "falls"} ${Math.abs(v)}% from ${a.reference_period === "PREV_CLOSE" ? "previous close" : `${r(a.reference_price ?? 0)} (price when created)`}`;
      case "DAY_HIGH": return `${t} makes a new intraday high`;
      default: return `${t} makes a new intraday low`;
    }
  }
  private metric(a: MAlert): number | null {
    const q = this.s.quotes[a.company_id];
    if (a.alert_type === "PRICE_ABOVE" || a.alert_type === "PRICE_BELOW") return q.current_price;
    if (a.alert_type === "PCT_CHANGE") {
      const ref = a.reference_period === "SINCE_CREATED" ? a.reference_price : q.prev_close;
      return ref ? Math.round(((q.current_price - ref) / ref) * 1000000) / 10000 : null;
    }
    return a.alert_type === "DAY_HIGH" ? q.day_high : q.day_low;
  }
  private validateAlert(input: Partial<AlertInput>, base?: MAlert) {
    const type = (input.alert_type ?? base?.alert_type) as AlertType;
    if (!["PRICE_ABOVE", "PRICE_BELOW", "PCT_CHANGE", "DAY_HIGH", "DAY_LOW"].includes(type)) fail(400, "INVALID_ALERT_TYPE", "Choose an alert type.");
    const cid = Number(input.company_id ?? base?.company_id);
    if (!companyById(cid)) fail(400, "UNKNOWN_COMPANY", "Choose a company from the list.");
    let target: number | null = null, ref: ReferencePeriod | null = null;
    const raw = input.target_value !== undefined ? input.target_value : base?.target_value;
    if (type === "PRICE_ABOVE" || type === "PRICE_BELOW") {
      target = Number(raw);
      if (!(target > 0)) fail(400, "INVALID_TARGET_VALUE", "Target price must be greater than zero.");
      target = round2(target);
    } else if (type === "PCT_CHANGE") {
      target = Number(raw);
      if (!target || Math.abs(target) > 100 || Number.isNaN(target)) fail(400, "INVALID_TARGET_VALUE", "Percentage must be non-zero and between -100 and 100.");
      ref = (input.reference_period ?? base?.reference_period ?? "PREV_CLOSE") as ReferencePeriod;
    } else ref = "SESSION";
    const description = input.description !== undefined ? (input.description?.trim().slice(0, 200) || null) : base?.description ?? null;
    return { type, cid, target, ref, description, pref: (input.notification_preference ?? base?.pref ?? "IN_APP") as NotificationPreference };
  }
  private baseline(a: MAlert, now: number, setReference: boolean) {
    const q = this.s.quotes[a.company_id];
    if (setReference && a.alert_type === "PCT_CHANGE" && a.reference_period === "SINCE_CREATED") a.reference_price = q.current_price;
    a.last_price = q.current_price; a.last_quote_time = q.last_updated; a.last_session = sessionOf(q.last_updated); a.last_value = this.metric(a); a.updated_at = now;
  }
  private createAlertSync(input: AlertInput, now: number): MAlert {
    const me = this.currentUser();
    const v = this.validateAlert(input);
    if (this.s.alerts.filter(a => a.user_id === me.user_id && (a.status === "ACTIVE" || a.status === "PAUSED")).length >= 100) fail(400, "TOO_MANY_ALERTS", "You can keep up to 100 active or paused alerts.");
    const a: MAlert = { alert_id: this.id("alert"), user_id: me.user_id, company_id: v.cid, alert_type: v.type, target_value: v.target, reference_period: v.ref, reference_price: null,
      description: v.description, status: "ACTIVE", pref: v.pref, created_at: now, updated_at: now, expires_at: input.expires_at ? Date.parse(input.expires_at) : null, triggered_at: null,
      last_price: null, last_value: null, last_quote_time: null, last_session: null };
    this.baseline(a, now, true);
    this.s.alerts.push(a);
    return a;
  }
  private alertView(a: MAlert): Alert {
    const c = companyById(a.company_id)!, q = this.s.quotes[a.company_id], m = this.metric(a);
    return { alert_id: a.alert_id, company_id: a.company_id, ticker: c.ticker, company_name: c.company_name, alert_type: a.alert_type, target_value: a.target_value,
      reference_period: a.reference_period, reference_price: a.reference_price, description: a.description, alert_status: a.status, notification_preference: a.pref,
      created_at: iso(a.created_at), updated_at: iso(a.updated_at), expires_at: a.expires_at ? iso(a.expires_at) : null, triggered_at: a.triggered_at ? iso(a.triggered_at) : null,
      condition_text: this.describe(a), current_price: q.current_price, price_time: iso(q.last_updated), price_stale: !this.fresh(a.company_id), day_high: q.day_high, day_low: q.day_low,
      distance_pct: a.alert_type.startsWith("PRICE") && a.target_value ? round2(((a.target_value - q.current_price) / q.current_price) * 100) : null,
      reference_value: a.alert_type === "PCT_CHANGE" ? (a.reference_period === "SINCE_CREATED" ? a.reference_price : q.prev_close) : null,
      current_change_pct: a.alert_type === "PCT_CHANGE" && m != null ? round2(m) : null };
  }
  private ownAlert(id: number): MAlert {
    const me = this.currentUser();
    return this.s.alerts.find(a => a.alert_id === id && a.user_id === me.user_id) ?? fail(404, "ALERT_NOT_FOUND", "Alert not found.");
  }
  alerts() {
    return this.wait((): AlertsResponse => {
      const me = this.currentUser();
      const mine = this.s.alerts.filter(a => a.user_id === me.user_id).sort((a, b) => b.created_at - a.created_at);
      const counts = { ACTIVE: 0, PAUSED: 0, TRIGGERED: 0, EXPIRED: 0 };
      mine.forEach(a => counts[a.status]++);
      const ids = new Set(mine.map(a => a.alert_id));
      const trigger_history = this.s.triggers.filter(t => ids.has(t.alert_id)).sort((a, b) => b.triggered_at - a.triggered_at).map(t => {
        const a = mine.find(x => x.alert_id === t.alert_id)!, c = companyById(a.company_id)!;
        return { trigger_id: t.trigger_id, alert_id: t.alert_id, alert_type: a.alert_type, ticker: c.ticker, company_name: c.company_name, trigger_price: t.trigger_price,
          previous_price: t.previous_price, quote_time: iso(t.quote_time), triggered_at: iso(t.triggered_at) };
      });
      return { alerts: mine.map(a => this.alertView(a)), counts, trigger_history };
    });
  }
  createAlert(input: AlertInput) { return this.wait(() => this.alertView(this.createAlertSync(input, this.now()))); }
  updateAlert(id: number, input: Partial<AlertInput>) {
    return this.wait(() => {
      const a = this.ownAlert(id);
      if (a.status !== "ACTIVE" && a.status !== "PAUSED") fail(409, "ALERT_NOT_EDITABLE", "Only active or paused alerts can be edited. Re-activate it first.");
      const v = this.validateAlert(input, a);
      Object.assign(a, { company_id: v.cid, alert_type: v.type, target_value: v.target, reference_period: v.ref, description: v.description, pref: v.pref });
      this.baseline(a, this.now(), true);
      return this.alertView(a);
    });
  }
  pauseAlert(id: number) {
    return this.wait(() => {
      const a = this.ownAlert(id);
      if (a.status !== "ACTIVE") fail(409, "INVALID_STATUS_CHANGE", "Only active alerts can be paused.");
      a.status = "PAUSED"; a.updated_at = this.now();
      return this.alertView(a);
    });
  }
  resumeAlert(id: number) {
    return this.wait(() => {
      const a = this.ownAlert(id);
      if (a.status !== "PAUSED") fail(409, "INVALID_STATUS_CHANGE", "Only paused alerts can be resumed.");
      a.status = "ACTIVE"; this.baseline(a, this.now(), false);
      return this.alertView(a);
    });
  }
  reactivateAlert(id: number) {
    return this.wait(() => {
      const a = this.ownAlert(id);
      if (a.status !== "TRIGGERED" && a.status !== "EXPIRED") fail(409, "INVALID_STATUS_CHANGE", "Only triggered or expired alerts can be re-activated.");
      a.status = "ACTIVE"; a.triggered_at = null; a.expires_at = null; this.baseline(a, this.now(), true);
      return this.alertView(a);
    });
  }
  deleteAlert(id: number) {
    return this.wait(() => {
      this.ownAlert(id);
      this.s.notifs.forEach(n => { if (n.alert_id === id) { n.alert_id = null; n.trigger_id = null; } });
      this.s.triggers = this.s.triggers.filter(t => t.alert_id !== id);
      this.s.alerts = this.s.alerts.filter(a => a.alert_id !== id);
    });
  }

  /** Same rules as the backend evaluator described in the handoff doc. */
  private evaluateAlerts(now: number): { evaluated: number; triggered: number } {
    let evaluated = 0, triggered = 0;
    for (const a of this.s.alerts) {
      if ((a.status === "ACTIVE" || a.status === "PAUSED") && a.expires_at && a.expires_at <= now) { a.status = "EXPIRED"; continue; }
      if (a.status !== "ACTIVE") continue;
      const q = this.s.quotes[a.company_id];
      if (now - q.last_updated > MAX_QUOTE_AGE_MIN * 60000) continue; // never on stale quotes
      if (a.last_quote_time != null && q.last_updated <= a.last_quote_time) continue;   // same quote twice
      evaluated++;
      const session = sessionOf(q.last_updated), newSession = a.last_session !== session;
      let prev = a.last_value;
      if (newSession && (a.alert_type === "DAY_HIGH" || a.alert_type === "DAY_LOW")) prev = null;
      if (newSession && a.alert_type === "PCT_CHANGE" && a.reference_period === "PREV_CLOSE") prev = 0;
      const cur = this.metric(a);
      if (cur != null && prev != null) {
        const t = a.target_value ?? 0;
        let hit = false, key = "once";
        if (a.alert_type === "PRICE_ABOVE") hit = prev < t && cur >= t;
        else if (a.alert_type === "PRICE_BELOW") hit = prev > t && cur <= t;
        else if (a.alert_type === "PCT_CHANGE") hit = t > 0 ? prev < t && cur >= t : prev > t && cur <= t;
        else { hit = a.alert_type === "DAY_HIGH" ? cur > prev : cur < prev; key = `session:${session}`; }
        if (hit && !this.s.triggers.some(x => x.alert_id === a.alert_id && x.key === key)) {
          const tid = this.id("trigger"), c = companyById(a.company_id)!;
          this.s.triggers.push({ trigger_id: tid, alert_id: a.alert_id, key, trigger_price: q.current_price, previous_price: a.last_price, quote_time: q.last_updated, triggered_at: now });
          const extra = a.alert_type === "DAY_HIGH" ? ` New day high ₹${q.day_high.toLocaleString("en-IN")}.` : a.alert_type === "DAY_LOW" ? ` New day low ₹${q.day_low.toLocaleString("en-IN")}.` : "";
          this.s.notifs.push({ notification_id: this.id("notification"), user_id: a.user_id, alert_id: a.alert_id, trigger_id: tid,
            title: `${c.ticker} alert triggered at ₹${q.current_price.toLocaleString("en-IN", { minimumFractionDigits: 2 })}`,
            message: `Condition: ${this.describe(a)}.${extra} ${c.company_name} traded at ₹${q.current_price.toLocaleString("en-IN", { minimumFractionDigits: 2 })}.`,
            is_read: false, created_at: now, browser_push: a.pref === "IN_APP_AND_BROWSER" });
          a.triggered_at = now;
          if (key === "once") a.status = "TRIGGERED";
          triggered++;
        }
      }
      a.last_price = q.current_price; a.last_value = cur; a.last_quote_time = q.last_updated; a.last_session = session;
    }
    return { evaluated, triggered };
  }

  // ============================================================ 8. notifications
  notifications(opts: { limit?: number; unreadOnly?: boolean } = {}) {
    return this.wait((): NotificationsResponse => {
      const me = this.currentUser();
      const mine = this.s.notifs.filter(n => n.user_id === me.user_id);
      const list = mine.filter(n => !opts.unreadOnly || !n.is_read).sort((a, b) => b.created_at - a.created_at || b.notification_id - a.notification_id).slice(0, opts.limit ?? 30);
      const notifications: AppNotification[] = list.map(n => {
        const t = this.s.triggers.find(x => x.trigger_id === n.trigger_id);
        return { notification_id: n.notification_id, alert_id: n.alert_id, title: n.title, message: n.message, notification_type: "ALERT", is_read: n.is_read,
          created_at: iso(n.created_at), browser_push: n.browser_push, trigger_price: t?.trigger_price ?? null, quote_time: t ? iso(t.quote_time) : null };
      });
      return { notifications, unread_count: mine.filter(n => !n.is_read).length };
    });
  }
  markNotificationRead(id: number) {
    return this.wait(() => {
      const me = this.currentUser();
      const n = this.s.notifs.find(x => x.notification_id === id && x.user_id === me.user_id) ?? fail(404, "NOTIFICATION_NOT_FOUND", "Notification not found.");
      n.is_read = true;
    });
  }
  markAllNotificationsRead() { return this.wait(() => { const me = this.currentUser(); this.s.notifs.forEach(n => { if (n.user_id === me.user_id) n.is_read = true; }); }); }

  // ============================================================ 9, 11. arena
  private card(c: MComp, me: MUser) {
    const now = this.now(), status = this.compStatus(c, now);
    const count = this.s.parts.filter(p => p.competition_id === c.competition_id).length;
    const joined = this.s.parts.some(p => p.competition_id === c.competition_id && p.user_id === me.user_id);
    const total = c.end_date - c.start_date, elapsed = Math.min(Math.max(now - c.start_date, 0), total);
    const full = c.max_participants != null && count >= c.max_participants;
    return { competition_id: c.competition_id, competition_name: c.name, description: c.description, starting_balance: c.starting_balance,
      start_date: iso(c.start_date), end_date: iso(c.end_date), max_participants: c.max_participants, participant_count: count, competition_type: c.type,
      allow_late_join: c.allow_late_join, status, seconds_to_start: Math.max(0, Math.floor((c.start_date - now) / 1000)),
      seconds_remaining: Math.max(0, Math.floor((c.end_date - now) / 1000)), progress_pct: Math.round((elapsed / total) * 1000) / 10,
      is_joined: joined, is_creator: c.creator_user_id === me.user_id, is_full: full,
      can_join: !joined && !full && (status === "UPCOMING" || (status === "ACTIVE" && c.allow_late_join)) };
  }
  private visible(c: MComp, me: MUser) {
    return c.type === "PUBLIC" || c.creator_user_id === me.user_id || me.roles.includes("admin") || this.s.parts.some(p => p.competition_id === c.competition_id && p.user_id === me.user_id);
  }
  private detail(c: MComp, me: MUser): CompetitionDetail {
    return { ...this.card(c, me), creator: this.s.users.find(u => u.user_id === c.creator_user_id)?.username ?? "—",
      rules: [
        "Virtual money only. No real money, broker or payouts are involved.",
        "Every participant starts with the starting balance in a separate competition portfolio.",
        "Your personal MarketPulse portfolio is never touched, and balances cannot be moved in or out.",
        `Trades execute at the latest stored price, only while the competition is active, and only if that price is fresher than ${MAX_QUOTE_AGE_MIN} minutes.`,
        "Sold shares are matched to your purchases first-in, first-out (FIFO).",
        "Ranking: return % = (portfolio value − starting capital) ÷ starting capital × 100; portfolio value = cash + holdings at the latest stored price.",
        "When the competition ends, the leaderboard is final.",
      ],
      scoring: { metric: "return_pct", formula: "(portfolio value − starting capital) / starting capital × 100", tiebreak: "equal return % shares the rank; listed by earlier join time" } };
  }
  private comp(id: number, me: MUser) {
    const c = this.s.comps.find(x => x.competition_id === Number(id));
    if (!c || !this.visible(c, me)) fail(404, "COMPETITION_NOT_FOUND", "Competition not found.");
    return c!;
  }
  watchlist() {
    return this.wait(() => {
      const me = this.currentUser();
      return (this.s.watch ?? []).filter(w => w.user_id === me.user_id).sort((a, b) => b.added_at - a.added_at).map(w => this.watchView(w));
    });
  }
  addToWatchlist(companyId: number) {
    return this.wait(() => {
      const me = this.currentUser();
      if (!COMPANIES.some(c => c.company_id === companyId)) fail(404, "COMPANY_NOT_FOUND", "Company not found");
      const list = (this.s.watch ??= []);
      let w = list.find(x => x.user_id === me.user_id && x.company_id === companyId);
      if (!w) { w = { user_id: me.user_id, company_id: companyId, added_at: this.now() }; list.push(w); }
      return this.watchView(w);
    });
  }
  removeFromWatchlist(companyId: number) {
    return this.wait(() => {
      const me = this.currentUser(), list = this.s.watch ?? [];
      const i = list.findIndex(x => x.user_id === me.user_id && x.company_id === companyId);
      if (i < 0) fail(404, "NOT_IN_WATCHLIST", "This stock is not in your watchlist");
      list.splice(i, 1);
    });
  }
  private watchView(w: { company_id: number; added_at: number }): WatchlistItem {
    const c = COMPANIES.find(x => x.company_id === w.company_id)!;
    return { company_id: c.company_id, company_name: c.company_name, ticker: c.ticker, sector_name: c.sector_name, added_at: new Date(w.added_at).toISOString() };
  }

  competitions() {
    return this.wait((): CompetitionList => {
      const me = this.currentUser();
      const competitions = this.s.comps.filter(c => this.visible(c, me)).sort((a, b) => b.start_date - a.start_date).map(c => {
        const card = this.card(c, me);
        if (!card.is_joined) return card;
        const row = this.leaderboardSync(c.competition_id).rows.find(r => r.user_id === me.user_id);
        return { ...card, my_rank: row?.rank ?? null, my_return_pct: row?.return_pct ?? null };
      });
      return { competitions, can_create: me.roles.includes("admin") || me.roles.includes("competition_creator") };
    });
  }
  competition(id: number) { return this.wait(() => { const me = this.currentUser(); return this.detail(this.comp(id, me), me); }); }
  createCompetition(input: CompetitionInput) {
    return this.wait((): CompetitionDetail => {
      const me = this.currentUser(), now = this.now();
      if (!me.roles.includes("admin") && !me.roles.includes("competition_creator")) fail(403, "FORBIDDEN", "Only admins and competition creators can create competitions.");
      const name = (input.competition_name ?? "").trim();
      if (name.length < 3 || name.length > 80) fail(400, "INVALID_NAME", "Competition name must be 3–80 characters.");
      const bal = Number(input.starting_balance);
      if (!(bal >= 1000 && bal <= 10000000)) fail(400, "INVALID_STARTING_BALANCE", "Starting balance must be between ₹1,000 and ₹1,00,00,000.");
      const start = Date.parse(input.start_date), end = Date.parse(input.end_date);
      if (Number.isNaN(start) || Number.isNaN(end)) fail(400, "INVALID_DATES", "Enter a start and end date.");
      if (end <= start) fail(400, "INVALID_DATES", "End date must be after the start date.");
      if (start < now - 5 * 60000) fail(400, "INVALID_DATES", "Start date cannot be in the past.");
      const max = input.max_participants ? Number(input.max_participants) : null;
      if (max != null && !(max >= 2 && max <= 10000)) fail(400, "INVALID_MAX_PARTICIPANTS", "Maximum participants must be between 2 and 10,000 (or empty for no limit).");
      let code: string | null = null;
      if (input.competition_type === "PRIVATE") {
        code = (input.invitation_code ?? "").trim().toUpperCase() || Array.from({ length: 8 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[Math.floor(this.rnd() * 32)]).join("");
        if (!/^[A-Z0-9]{6,20}$/.test(code)) fail(400, "INVALID_INVITATION_CODE", "Invitation code must be 6–20 letters or digits.");
        if (this.s.comps.some(c => c.code === code)) fail(409, "CODE_IN_USE", "That invitation code is already used.");
      }
      const c: MComp = { competition_id: this.id("competition"), name, description: (input.description ?? "").trim(), creator_user_id: me.user_id, starting_balance: bal,
        start_date: start, end_date: end, max_participants: max, type: input.competition_type === "PRIVATE" ? "PRIVATE" : "PUBLIC", code, allow_late_join: !!input.allow_late_join, created_at: now };
      this.s.comps.push(c);
      return { ...this.detail(c, me), ...(code ? { invitation_code: code } : {}) };
    });
  }
  private joinSync(c: MComp, me: MUser, code?: string) {
    const st = this.compStatus(c);
    if (c.type === "PRIVATE" && (code ?? "").trim().toUpperCase() !== c.code) fail(403, "INVALID_INVITATION_CODE", "This is a private competition. Enter a valid invitation code.");
    if (this.s.parts.some(p => p.competition_id === c.competition_id && p.user_id === me.user_id)) fail(409, "ALREADY_JOINED", "You have already joined this competition.");
    if (st === "COMPLETED") fail(409, "COMPETITION_CLOSED", "This competition is no longer open.");
    if (st === "ACTIVE" && !c.allow_late_join) fail(409, "JOIN_DEADLINE_PASSED", "This competition has already started and does not allow late joining.");
    if (c.max_participants != null && this.s.parts.filter(p => p.competition_id === c.competition_id).length >= c.max_participants) fail(409, "COMPETITION_FULL", "This competition is full.");
    const now = this.now();
    this.s.parts.push({ competition_id: c.competition_id, user_id: me.user_id, joined_at: now, starting_balance: c.starting_balance });
    this.s.accounts.push({ account_id: this.id("account"), user_id: me.user_id, competition_id: c.competition_id, cash: c.starting_balance });
    return this.detail(c, me);
  }
  joinCompetition(id: number, code?: string) {
    return this.wait(() => {
      const me = this.currentUser();
      const c = this.s.comps.find(x => x.competition_id === Number(id)) ?? fail(404, "COMPETITION_NOT_FOUND", "Competition not found.");
      return this.joinSync(c, me, code);
    });
  }
  joinByInvitationCode(code: string) {
    return this.wait(() => {
      const me = this.currentUser();
      const c = this.s.comps.find(x => x.code && x.code === code.trim().toUpperCase()) ?? fail(404, "INVALID_INVITATION_CODE", "No competition matches that invitation code.");
      return this.joinSync(c, me, code);
    });
  }
  regenerateInvitationCode(id: number) {
    return this.wait(() => {
      const me = this.currentUser(), c = this.comp(id, me);
      if (c.creator_user_id !== me.user_id && !me.roles.includes("admin")) fail(403, "FORBIDDEN", "Only the creator can manage the invitation code.");
      if (c.type !== "PRIVATE") fail(400, "NOT_PRIVATE", "Public competitions have no invitation code.");
      c.code = Array.from({ length: 8 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[Math.floor(this.rnd() * 32)]).join("");
      return { competition_id: c.competition_id, invitation_code: c.code };
    });
  }
  private leaderboardSync(id: number): Leaderboard {
    const c = this.s.comps.find(x => x.competition_id === id)!, now = this.now(), status = this.compStatus(c, now);
    const rows: LeaderboardEntry[] = this.s.parts.filter(p => p.competition_id === id).map(p => {
      const acct = this.s.accounts.find(a => a.user_id === p.user_id && a.competition_id === id)!;
      const lots = this.s.lots.filter(l => l.account_id === acct.account_id && l.rem > 0);
      const stale = new Set<string>();
      const priceOf = (cid: number) => status === "COMPLETED"
        ? (this.history[cid].find(b => Date.parse(b.trade_date) <= c.end_date)?.close_price ?? this.s.quotes[cid].current_price)
        : this.s.quotes[cid].current_price;
      const hv = round2(lots.reduce((s, l) => { if (status !== "COMPLETED" && !this.fresh(l.company_id, now)) stale.add(companyById(l.company_id)!.ticker); return s + l.rem * priceOf(l.company_id); }, 0));
      const value = round2(acct.cash + hv);
      return { competition_id: id, user_id: p.user_id, username: this.s.users.find(u => u.user_id === p.user_id)!.username, joined_at: iso(p.joined_at),
        participant_status: "ACTIVE" as const, starting_capital: p.starting_balance, cash_balance: acct.cash, holdings_value: hv, portfolio_value: value,
        profit_loss: round2(value - p.starting_balance), return_pct: pctOf(value - p.starting_balance, p.starting_balance) ?? 0,
        trade_count: this.s.txs.filter(t => t.account_id === acct.account_id).length, stale_tickers: [...stale], unpriced_tickers: [], rank: null as number | null };
    }).sort((a, b) => b.return_pct - a.return_pct || Date.parse(a.joined_at) - Date.parse(b.joined_at));
    let prev: number | null = null, rank = 0;
    rows.forEach((r, i) => { if (r.return_pct !== prev) { rank = i + 1; prev = r.return_pct; } r.rank = rank; });
    return { competition_id: id, status, final: status === "COMPLETED", valuation_basis: status === "COMPLETED" ? "END_OF_COMPETITION" : "LATEST_QUOTE",
      computed_at: iso(now), price_as_of: iso(Math.max(...Object.values(this.s.quotes).map(q => q.last_updated))), rows };
  }
  leaderboard(id: number) { return this.wait(() => { const me = this.currentUser(); this.comp(id, me); return this.leaderboardSync(id); }); }
}
