import type {
  Alert, AlertInput, AlertsResponse, AuthSession, Company, CompetitionDetail, CompetitionInput,
  CompetitionList, CompetitionPortfolio, Leaderboard, LotDetail, LotsResponse, NotificationsResponse, Portfolio,
  PriceBar, Quote, Sector, Trade, TradePreview, TradeRequest, TradeResult, User, WatchlistItem,
} from "../types/models";

/** Which money account an operation targets. Personal and competition accounts never mix. */
export type AccountRef = { kind: "personal" } | { kind: "competition"; competitionId: number; name?: string };
export const PERSONAL: AccountRef = { kind: "personal" };

export type PortfolioFor<A extends AccountRef> = A extends { kind: "competition" } ? CompetitionPortfolio : Portfolio;

/**
 * Everything the UI needs from a backend. Two implementations exist:
 *  - HttpApi (api/http.ts): the real backend, routes in backend/app.py and backend/mp/routes.py
 *  - MockApi (api/mock/mockApi.ts): in-browser demo data, for development without a backend
 * UI code only ever talks to this interface (via `api` from api/index.ts).
 */
export interface MarketPulseApi {
  readonly mode: "mock" | "live";

  // 1. authentication
  login(username: string, password: string): Promise<AuthSession>;
  register(username: string, password: string): Promise<AuthSession>;
  logout(): Promise<void>;
  me(): Promise<User>;

  // 2. stock search + market prices
  companies(): Promise<Company[]>;
  quotes(): Promise<Quote[]>;
  sectors(): Promise<Sector[]>;
  company(companyId: number): Promise<Quote>;
  priceHistory(companyId: number, limit: number): Promise<PriceBar[]>;
  historyRecordCount(): Promise<number | null>;

  // 3–6, 10. portfolios, trading, trade performance, FIFO preview (personal or competition account)
  portfolio(account: AccountRef): Promise<Portfolio | CompetitionPortfolio>;
  previewTrade(account: AccountRef, req: TradeRequest): Promise<TradePreview>;
  placeTrade(account: AccountRef, req: TradeRequest): Promise<TradeResult>;
  transactions(account: AccountRef): Promise<Trade[]>;
  lots(account: AccountRef): Promise<LotsResponse>;
  lot(account: AccountRef, lotId: number): Promise<LotDetail>;

  // watchlist (existing watchlist table)
  watchlist(): Promise<WatchlistItem[]>;
  addToWatchlist(companyId: number): Promise<WatchlistItem>;
  removeFromWatchlist(companyId: number): Promise<void>;

  // 7. smart alerts
  alerts(): Promise<AlertsResponse>;
  createAlert(input: AlertInput): Promise<Alert>;
  updateAlert(alertId: number, input: Partial<AlertInput>): Promise<Alert>;
  pauseAlert(alertId: number): Promise<Alert>;
  resumeAlert(alertId: number): Promise<Alert>;
  reactivateAlert(alertId: number): Promise<Alert>;
  deleteAlert(alertId: number): Promise<void>;

  // 8. notifications
  notifications(opts?: { limit?: number; unreadOnly?: boolean }): Promise<NotificationsResponse>;
  markNotificationRead(notificationId: number): Promise<void>;
  markAllNotificationsRead(): Promise<void>;

  // 9, 11. trading arena + leaderboards
  competitions(): Promise<CompetitionList>;
  competition(competitionId: number): Promise<CompetitionDetail>;
  createCompetition(input: CompetitionInput): Promise<CompetitionDetail>;
  joinCompetition(competitionId: number, invitationCode?: string): Promise<CompetitionDetail>;
  joinByInvitationCode(invitationCode: string): Promise<CompetitionDetail>;
  regenerateInvitationCode(competitionId: number): Promise<{ competition_id: number; invitation_code: string }>;
  leaderboard(competitionId: number): Promise<Leaderboard>;
}

