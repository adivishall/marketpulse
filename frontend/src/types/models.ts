/**
 * Data models exchanged with the backend. These are the shapes documented in
 * backend/app.py and backend/mp/routes.py. Money/prices are rupee numbers (2 dp), percentages
 * are plain numbers (8.33 = 8.33%), timestamps are ISO-8601 strings in UTC ("…Z").
 */

export type ISODateTime = string;
export type ISODate = string;

// ------------------------------------------------------------------ auth
export type Role = "admin" | "competition_creator";

export interface User {
  user_id: number;
  username: string;
  /** Drives admin-only UI (e.g. creating competitions). Comes from the backend. */
  roles: Role[];
}

export interface AuthSession {
  /** Bearer token. Omitted when the backend uses cookie sessions. */
  token?: string;
  user: User;
}

// ------------------------------------------------------------- market data
export interface Company {
  company_id: number;
  company_name: string;
  ticker: string;
  sector_name: string | null;
  exchange: string | null;
}

/** A stock the user is watching (GET /api/watchlist). Prices come from the quotes list. */
export interface WatchlistItem {
  company_id: number;
  company_name: string;
  ticker: string;
  sector_name: string | null;
  added_at: ISODateTime;
}

/** Latest stored quote for a company (a "Stock" in the UI). */
export interface Quote extends Company {
  current_price: number | null;
  open_price: number | null;
  day_high: number | null;
  day_low: number | null;
  volume: number | null;
  last_updated: ISODateTime | null;
}
export type Stock = Quote;

export interface Sector {
  sector_id?: number;
  sector_name: string;
  company_count: number;
}

export interface PriceBar {
  company_id?: number;
  trade_date: ISODate;
  open_price: number | null;
  high_price: number | null;
  low_price: number | null;
  close_price: number | null;
  volume: number | null;
}

// ------------------------------------------------------------- portfolio
/** Fields describing how fresh the price used for a valuation is. */
export interface PriceInfo {
  latest_price: number | null;
  price_time: ISODateTime | null;
  price_stale: boolean;
  price_available: boolean;
}

export interface Holding extends PriceInfo {
  company_id: number;
  company_name: string;
  ticker: string;
  sector_name: string | null;
  quantity: number;
  /** Cost of the remaining FIFO lots divided by quantity. */
  average_buy_price: number;
  invested: number;
  market_value: number | null;
  unrealized_pl: number | null;
  return_pct: number | null;
  weight_pct: number | null;
}

export interface Portfolio {
  cash_balance: number;
  holdings: Holding[];
  invested: number;
  market_value: number;
  total_value: number;
  unrealized_pl: number;
  realized_pl: number;
  valuation_has_stale_prices: boolean;
  updated_at?: ISODateTime | null;
}

/** Competition portfolios carry the same fields plus competition context. */
export interface CompetitionPortfolio extends Portfolio {
  starting_capital: number;
  competition_status: CompetitionStatus;
  return_pct: number | null;
  rank: number | null;
  participant_count: number;
}

export type TradeSide = "BUY" | "SELL";

export interface Trade {
  transaction_id: number;
  company_id: number;
  company_name: string;
  ticker: string;
  transaction_type: TradeSide;
  quantity: number;
  price_per_share: number;
  total_amount: number;
  transaction_time: ISODateTime;
  /** Sum of the sale allocations for SELL transactions; null for BUY. */
  realized_pl: number | null;
}

export type LotStatus = "OPEN" | "PARTIALLY_SOLD" | "CLOSED";

/** One purchase ("individual trade"), tracked with FIFO. */
export interface PurchaseLot extends PriceInfo {
  lot_id: number;
  /** Displayed as "Trade #"; normally equal to lot_id. */
  trade_id: number;
  buy_transaction_id: number | null;
  company_id: number;
  company_name: string;
  ticker: string;
  purchase_timestamp: ISODateTime;
  purchase_price: number;
  original_quantity: number;
  remaining_quantity: number;
  sold_quantity: number;
  original_amount: number;
  remaining_cost: number;
  current_value: number | null;
  unrealized_pl: number | null;
  return_pct: number | null;
  realized_pl: number;
  realized_return_pct: number | null;
  lot_status: LotStatus;
  source?: "TRADE" | "BACKFILL_OPENING";
}

export interface TradeRef {
  lot_id: number;
  ticker: string;
  company_name: string;
  return_pct: number | null;
  unrealized_pl: number | null;
}

export interface LotSummary {
  total_lots: number;
  open_trades: number;
  closed_trades: number;
  profitable_trades: number;
  loss_making_trades: number;
  best_trade: TradeRef | null;
  worst_trade: TradeRef | null;
  total_realized_pl: number;
  total_unrealized_pl: number;
  has_stale_prices: boolean;
}

export interface LotsResponse {
  accounting_method: "FIFO";
  summary: LotSummary;
  lots: PurchaseLot[];
}

/** How many shares of a purchase lot a SELL consumed. */
export interface SaleAllocation {
  allocation_id: number;
  sell_transaction_id: number;
  lot_id: number;
  sold_at: ISODateTime;
  quantity: number;
  purchase_price: number;
  sell_price: number;
  cost_basis: number;
  proceeds: number;
  realized_pl: number;
}

export interface LotDetail extends PurchaseLot {
  sale_allocations: SaleAllocation[];
}

export interface TradeRequest {
  company_id: number;
  side: TradeSide;
  quantity: number;
}

/** One line of a FIFO preview or of an executed sell. */
export interface AllocationLine {
  lot_id: number;
  purchase_timestamp?: ISODateTime;
  quantity: number;
  purchase_price: number;
  sell_price: number;
  cost_basis: number;
  realized_pl: number;
  remaining_quantity: number;
  lot_status: LotStatus;
}

export interface TradePreview {
  side: TradeSide;
  company_id: number;
  ticker: string;
  quantity: number;
  price_per_share: number;
  estimated_total: number;
  quote_time: ISODateTime | null;
  quote_stale: boolean;
  cash_available: number;
  shares_held: number;
  /** FIFO lots a SELL would consume (empty for BUY). */
  allocations: AllocationLine[];
  estimated_realized_pl: number | null;
  /** Problems that would make the order fail, e.g. "Not enough cash". Empty = valid. */
  warnings: string[];
  /** "server" = backend preview endpoint, "client-estimate" = calculated in the browser. */
  source: "server" | "client-estimate";
}

export interface TradeResult {
  transaction_id: number;
  transaction_type: TradeSide;
  company_id: number;
  ticker: string;
  quantity: number;
  price_per_share: number;
  total_amount: number;
  transaction_time: ISODateTime;
  cash_balance: number;
  realized_pl: number | null;
  allocations: AllocationLine[];
}

// ------------------------------------------------------------ alerts
export type AlertType = "PRICE_ABOVE" | "PRICE_BELOW" | "PCT_CHANGE" | "DAY_HIGH" | "DAY_LOW";
export type AlertStatus = "ACTIVE" | "PAUSED" | "TRIGGERED" | "EXPIRED";
export type ReferencePeriod = "PREV_CLOSE" | "SINCE_CREATED" | "SESSION";
export type NotificationPreference = "IN_APP" | "IN_APP_AND_BROWSER";

export interface Alert {
  alert_id: number;
  company_id: number;
  ticker: string;
  company_name: string;
  alert_type: AlertType;
  /** ₹ for PRICE_*, signed % for PCT_CHANGE (3 = rise 3%, -2.5 = fall 2.5%), null for DAY_*. */
  target_value: number | null;
  reference_period: ReferencePeriod | null;
  reference_price: number | null;
  description: string | null;
  alert_status: AlertStatus;
  notification_preference: NotificationPreference;
  created_at: ISODateTime;
  updated_at: ISODateTime;
  expires_at: ISODateTime | null;
  triggered_at: ISODateTime | null;
  /** Human sentence from the backend, e.g. "TCS rises to or above ₹3,600.00". */
  condition_text: string;
  current_price: number | null;
  price_time: ISODateTime | null;
  price_stale: boolean;
  day_high: number | null;
  day_low: number | null;
  distance_pct?: number | null;
  reference_value?: number | null;
  current_change_pct?: number | null;
}

export interface AlertInput {
  company_id: number;
  alert_type: AlertType;
  target_value?: number | null;
  reference_period?: Exclude<ReferencePeriod, "SESSION">;
  description?: string | null;
  notification_preference?: NotificationPreference;
  expires_at?: ISODateTime | null;
}

export interface AlertTrigger {
  trigger_id: number;
  alert_id: number;
  alert_type: AlertType;
  ticker: string;
  company_name: string;
  trigger_price: number;
  previous_price: number | null;
  quote_time: ISODateTime;
  triggered_at: ISODateTime;
}

export interface AlertsResponse {
  alerts: Alert[];
  counts: Record<AlertStatus, number>;
  trigger_history: AlertTrigger[];
}

export interface AppNotification {
  notification_id: number;
  alert_id: number | null;
  title: string;
  message: string;
  notification_type: "ALERT" | "COMPETITION" | "SYSTEM";
  is_read: boolean;
  created_at: ISODateTime;
  /** The alert asked for a browser pop-up (shown only if the user enabled them). */
  browser_push: boolean;
  trigger_price?: number | null;
  quote_time?: ISODateTime | null;
}

export interface NotificationsResponse {
  notifications: AppNotification[];
  unread_count: number;
}

// ------------------------------------------------------------ arena
export type CompetitionStatus = "UPCOMING" | "ACTIVE" | "COMPLETED" | "CANCELLED";
export type CompetitionType = "PUBLIC" | "PRIVATE";

export interface Competition {
  competition_id: number;
  competition_name: string;
  description: string | null;
  starting_balance: number;
  start_date: ISODateTime;
  end_date: ISODateTime;
  max_participants: number | null;
  participant_count: number;
  competition_type: CompetitionType;
  allow_late_join: boolean;
  status: CompetitionStatus;
  seconds_to_start: number;
  seconds_remaining: number;
  progress_pct: number;
  is_joined: boolean;
  is_creator: boolean;
  can_join: boolean;
  is_full: boolean;
  /** Only for competitions the user joined. */
  my_rank?: number | null;
  my_return_pct?: number | null;
}

export interface CompetitionDetail extends Competition {
  rules: string[];
  scoring: { metric: string; formula: string; tiebreak: string };
  creator: string;
  /** Returned once, only to the creator, right after creating a private competition. */
  invitation_code?: string;
}

export interface CompetitionList {
  competitions: Competition[];
  /** Whether the signed-in user may create competitions (from their roles). */
  can_create: boolean;
}

export interface CompetitionInput {
  competition_name: string;
  description?: string;
  starting_balance: number;
  start_date: ISODateTime;
  end_date: ISODateTime;
  max_participants?: number | null;
  competition_type: CompetitionType;
  invitation_code?: string | null;
  allow_late_join?: boolean;
}

/** A user's participation in a competition. */
export interface CompetitionMembership {
  competition_id: number;
  user_id: number;
  joined_at: ISODateTime;
  participant_status: "ACTIVE" | "WITHDRAWN" | "DISQUALIFIED";
  starting_capital: number;
}

export interface LeaderboardEntry extends CompetitionMembership {
  rank: number | null;
  username: string;
  cash_balance: number;
  holdings_value: number;
  portfolio_value: number;
  profit_loss: number;
  return_pct: number;
  trade_count: number;
  stale_tickers: string[];
  unpriced_tickers: string[];
}

export interface Leaderboard {
  competition_id: number;
  status: CompetitionStatus;
  final: boolean;
  valuation_basis: "LATEST_QUOTE" | "END_OF_COMPETITION";
  computed_at: ISODateTime;
  price_as_of: ISODateTime | null;
  rows: LeaderboardEntry[];
}

// ------------------------------------------------------------ errors
export interface ApiErrorBody {
  error: { code: string; message: string; [extra: string]: unknown };
}
