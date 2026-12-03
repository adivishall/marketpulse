import { config } from "../config";
import { estimateTradePreview } from "../lib/fifoPreview";
import type {
  Alert, AlertInput, AlertsResponse, AuthSession, Company, CompetitionDetail, CompetitionInput, CompetitionList,
  CompetitionPortfolio, Leaderboard, LotDetail, LotsResponse, NotificationsResponse, Portfolio, PriceBar, Quote,
  Sector, Trade, TradePreview, TradeRequest, TradeResult, User, WatchlistItem, ApiErrorBody,
} from "../types/models";
import type { AccountRef, MarketPulseApi } from "./contract";
import { ApiError, UNAUTHORIZED_EVENT } from "./errors";
import { tokenStore } from "./token";

const enc = encodeURIComponent;

/** Base path for an account's portfolio-shaped endpoints. */
export function accountBase(a: AccountRef): string {
  return a.kind === "personal" ? "/api/portfolio" : `/api/competitions/${enc(a.competitionId)}`;
}
const summaryPath = (a: AccountRef) => (a.kind === "personal" ? "/api/portfolio" : `${accountBase(a)}/portfolio`);

/**
 * Live adapter: talks to the real backend. Routes and payloads are the ones proposed in
 * backend/app.py and backend/mp/routes.py; change them here only (UI code never builds URLs).
 */
export class HttpApi implements MarketPulseApi {
  readonly mode = "live" as const;

  constructor(private readonly baseUrl = config.apiBaseUrl) {}

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { Accept: "application/json" };
    const token = config.authStrategy === "bearer" ? tokenStore.get() : null;
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let res: Response;
    try {
      res = await fetch(this.baseUrl + path, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body),
        credentials: config.authStrategy === "cookie" ? "include" : "same-origin",
      });
    } catch {
      throw new ApiError(`Could not reach the server at ${this.baseUrl}. Check that the backend is running and CORS allows this site.`, 0, "NETWORK");
    }
    if (res.status === 204) return undefined as T;
    let data: unknown = null;
    try { data = await res.json(); } catch { /* empty or non-JSON body */ }
    if (!res.ok) {
      const err = (data as ApiErrorBody | null)?.error;
      if (res.status === 401 && typeof document !== "undefined") document.dispatchEvent(new CustomEvent(UNAUTHORIZED_EVENT));
      throw new ApiError(err?.message || `${method} ${path} failed (HTTP ${res.status}).`, res.status, err?.code || `HTTP_${res.status}`, err);
    }
    return data as T;
  }
  private get<T>(path: string) { return this.request<T>("GET", path); }
  private post<T>(path: string, body: unknown = {}) { return this.request<T>("POST", path, body); }

  // 1. auth
  async login(username: string, password: string) {
    const s = await this.post<AuthSession>("/api/auth/login", { username, password });
    if (s.token) tokenStore.set(s.token);
    return s;
  }
  async register(username: string, password: string) {
    const s = await this.post<AuthSession>("/api/auth/register", { username, password });
    if (s.token) tokenStore.set(s.token);
    return s;
  }
  async logout() {
    try { await this.post<void>("/api/auth/logout"); } finally { tokenStore.clear(); }
  }
  me() { return this.get<User>("/api/auth/me"); }

  // 2. market (existing MarketPulse endpoints)
  companies() { return this.get<Company[]>("/api/companies"); }
  quotes() { return this.get<Quote[]>("/api/quotes"); }
  sectors() { return this.get<Sector[]>("/api/sectors"); }
  async company(id: number) {
    const r = await this.get<Quote | Quote[]>(`/api/company/${enc(id)}`);
    return Array.isArray(r) ? r[0] : r;
  }
  priceHistory(id: number, limit: number) { return this.get<PriceBar[]>(`/api/stock-prices?company_id=${enc(id)}&limit=${enc(limit)}`); }
  async historyRecordCount() {
    try { return (await this.get<PriceBar[]>("/api/stock-prices?limit=100000")).length; } catch { return null; }
  }

  // 3–6, 10. portfolios + trading
  portfolio(a: AccountRef) { return this.get<Portfolio | CompetitionPortfolio>(summaryPath(a)); }
  transactions(a: AccountRef) { return this.get<Trade[]>(`${accountBase(a)}/transactions`); }
  lots(a: AccountRef) { return this.get<LotsResponse>(`${accountBase(a)}/lots`); }
  lot(a: AccountRef, lotId: number) { return this.get<LotDetail>(`${accountBase(a)}/lots/${enc(lotId)}`); }
  placeTrade(a: AccountRef, req: TradeRequest) { return this.post<TradeResult>(`${accountBase(a)}/trades`, req); }

  /** Uses the backend preview endpoint; if the backend hasn't built it yet (404/405/501), estimates in the browser. */
  async previewTrade(a: AccountRef, req: TradeRequest): Promise<TradePreview> {
    try {
      return { ...(await this.post<TradePreview>(`${accountBase(a)}/trades/preview`, req)), source: "server" };
    } catch (e) {
      if (!(e instanceof ApiError) || ![404, 405, 501].includes(e.status)) throw e;
      const [portfolio, lots, quotes] = await Promise.all([this.portfolio(a), this.lots(a), this.quotes()]);
      return estimateTradePreview(req, { portfolio, lots: lots.lots, quote: quotes.find(q => q.company_id === req.company_id) ?? null, maxQuoteAgeMinutes: config.maxQuoteAgeMinutes });
    }
  }

  // 7. alerts
  alerts() { return this.get<AlertsResponse>("/api/alerts"); }
  createAlert(input: AlertInput) { return this.post<Alert>("/api/alerts", input); }
  updateAlert(id: number, input: Partial<AlertInput>) { return this.request<Alert>("PATCH", `/api/alerts/${enc(id)}`, input); }
  pauseAlert(id: number) { return this.post<Alert>(`/api/alerts/${enc(id)}/pause`); }
  resumeAlert(id: number) { return this.post<Alert>(`/api/alerts/${enc(id)}/resume`); }
  reactivateAlert(id: number) { return this.post<Alert>(`/api/alerts/${enc(id)}/reactivate`); }
  deleteAlert(id: number) { return this.request<void>("DELETE", `/api/alerts/${enc(id)}`); }

  // 8. notifications
  notifications(opts: { limit?: number; unreadOnly?: boolean } = {}) {
    const q = new URLSearchParams({ limit: String(opts.limit ?? 30) });
    if (opts.unreadOnly) q.set("unread", "1");
    return this.get<NotificationsResponse>(`/api/notifications?${q}`);
  }
  async markNotificationRead(id: number) { await this.post(`/api/notifications/${enc(id)}/read`); }
  async markAllNotificationsRead() { await this.post("/api/notifications/read-all"); }

  // 9, 11. arena
  watchlist() { return this.get<WatchlistItem[]>("/api/watchlist"); }
  addToWatchlist(companyId: number) { return this.post<WatchlistItem>("/api/watchlist", { company_id: companyId }); }
  async removeFromWatchlist(companyId: number) { await this.request<unknown>("DELETE", `/api/watchlist/${enc(companyId)}`); }

  competitions() { return this.get<CompetitionList>("/api/competitions"); }
  competition(id: number) { return this.get<CompetitionDetail>(`/api/competitions/${enc(id)}`); }
  createCompetition(input: CompetitionInput) { return this.post<CompetitionDetail>("/api/competitions", input); }
  joinCompetition(id: number, invitation_code?: string) {
    return this.post<CompetitionDetail>(`/api/competitions/${enc(id)}/join`, invitation_code ? { invitation_code } : {});
  }
  joinByInvitationCode(invitation_code: string) { return this.post<CompetitionDetail>("/api/competitions/join-by-code", { invitation_code }); }
  regenerateInvitationCode(id: number) { return this.post<{ competition_id: number; invitation_code: string }>(`/api/competitions/${enc(id)}/invitation-code`); }
  leaderboard(id: number) { return this.get<Leaderboard>(`/api/competitions/${enc(id)}/leaderboard`); }
}
