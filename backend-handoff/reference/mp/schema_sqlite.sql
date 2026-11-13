-- SQLite schema for the DEV reference server only.
-- Production uses MySQL: see ../../migrations/*.sql (new tables) and the
-- team's existing schema (companies, quotes, stock_prices, users, portfolios,
-- holdings, transactions). The "existing" tables below are stand-ins so the
-- reference server can run on its own.

-- ---------- stand-ins for EXISTING tables ----------
CREATE TABLE IF NOT EXISTS sectors (
  sector_id INTEGER PRIMARY KEY, sector_name TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS companies (
  company_id INTEGER PRIMARY KEY, company_name TEXT NOT NULL, ticker TEXT NOT NULL UNIQUE,
  sector_id INTEGER REFERENCES sectors(sector_id), exchange TEXT NOT NULL DEFAULT 'NSE');
CREATE TABLE IF NOT EXISTS quotes (           -- latest quote per company (written by the updater)
  company_id INTEGER PRIMARY KEY REFERENCES companies(company_id),
  current_price DECIMAL(12,2), open_price DECIMAL(12,2), day_high DECIMAL(12,2), day_low DECIMAL(12,2),
  volume INTEGER, last_updated DATETIME);
CREATE TABLE IF NOT EXISTS stock_prices (     -- daily history
  price_id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(company_id),
  trade_date DATE NOT NULL, open_price DECIMAL(12,2), high_price DECIMAL(12,2), low_price DECIMAL(12,2),
  close_price DECIMAL(12,2), volume INTEGER, UNIQUE(company_id, trade_date));
CREATE TABLE IF NOT EXISTS users (
  user_id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
  created_at DATETIME NOT NULL);
CREATE TABLE IF NOT EXISTS api_tokens (       -- dev auth only
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(user_id), expires_at DATETIME NOT NULL);
CREATE TABLE IF NOT EXISTS portfolios (
  portfolio_id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL UNIQUE REFERENCES users(user_id),
  cash_balance DECIMAL(14,2) NOT NULL, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL);
CREATE TABLE IF NOT EXISTS holdings (
  holding_id INTEGER PRIMARY KEY, portfolio_id INTEGER NOT NULL REFERENCES portfolios(portfolio_id),
  company_id INTEGER NOT NULL REFERENCES companies(company_id), quantity INTEGER NOT NULL,
  average_buy_price DECIMAL(12,2) NOT NULL, updated_at DATETIME NOT NULL, UNIQUE(portfolio_id, company_id));
CREATE TABLE IF NOT EXISTS transactions (
  transaction_id INTEGER PRIMARY KEY, portfolio_id INTEGER NOT NULL REFERENCES portfolios(portfolio_id),
  company_id INTEGER NOT NULL REFERENCES companies(company_id),
  transaction_type TEXT NOT NULL CHECK (transaction_type IN ('BUY','SELL')),
  quantity INTEGER NOT NULL CHECK (quantity > 0), price_per_share DECIMAL(12,2) NOT NULL,
  total_amount DECIMAL(14,2) NOT NULL, transaction_time DATETIME NOT NULL);

-- ---------- NEW: migration 001 (purchase lots, FIFO) ----------
CREATE TABLE IF NOT EXISTS user_roles (
  user_id INTEGER NOT NULL REFERENCES users(user_id), role TEXT NOT NULL CHECK (role IN ('admin','competition_creator')),
  granted_at DATETIME NOT NULL, PRIMARY KEY (user_id, role));
CREATE TABLE IF NOT EXISTS purchase_lots (
  lot_id INTEGER PRIMARY KEY, portfolio_id INTEGER NOT NULL REFERENCES portfolios(portfolio_id),
  company_id INTEGER NOT NULL REFERENCES companies(company_id),
  buy_transaction_id INTEGER UNIQUE REFERENCES transactions(transaction_id),
  purchase_price DECIMAL(12,2) NOT NULL CHECK (purchase_price > 0),
  original_quantity INTEGER NOT NULL CHECK (original_quantity > 0),
  remaining_quantity INTEGER NOT NULL CHECK (remaining_quantity >= 0 AND remaining_quantity <= original_quantity),
  purchase_timestamp DATETIME NOT NULL,
  lot_status TEXT NOT NULL DEFAULT 'OPEN' CHECK (lot_status IN ('OPEN','PARTIALLY_SOLD','CLOSED')),
  source TEXT NOT NULL DEFAULT 'TRADE' CHECK (source IN ('TRADE','BACKFILL_OPENING')),
  updated_at DATETIME NOT NULL);
CREATE INDEX IF NOT EXISTS idx_lots_fifo ON purchase_lots(portfolio_id, company_id, remaining_quantity, purchase_timestamp, lot_id);
CREATE TABLE IF NOT EXISTS lot_sale_allocations (
  allocation_id INTEGER PRIMARY KEY,
  sell_transaction_id INTEGER NOT NULL REFERENCES transactions(transaction_id),
  lot_id INTEGER NOT NULL REFERENCES purchase_lots(lot_id),
  quantity INTEGER NOT NULL CHECK (quantity > 0), purchase_price DECIMAL(12,2) NOT NULL,
  sell_price DECIMAL(12,2) NOT NULL, cost_basis DECIMAL(14,2) NOT NULL, proceeds DECIMAL(14,2) NOT NULL,
  realized_pl DECIMAL(14,2) NOT NULL, allocated_at DATETIME NOT NULL, UNIQUE(sell_transaction_id, lot_id));
CREATE INDEX IF NOT EXISTS idx_alloc_lot ON lot_sale_allocations(lot_id);

-- ---------- NEW: migration 002 (alerts + notifications) ----------
CREATE TABLE IF NOT EXISTS alerts (
  alert_id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(user_id),
  company_id INTEGER NOT NULL REFERENCES companies(company_id),
  alert_type TEXT NOT NULL CHECK (alert_type IN ('PRICE_ABOVE','PRICE_BELOW','PCT_CHANGE','DAY_HIGH','DAY_LOW')),
  target_value DECIMAL(12,2), reference_price DECIMAL(12,2),
  reference_period TEXT CHECK (reference_period IN ('PREV_CLOSE','SINCE_CREATED','SESSION')),
  description TEXT, alert_status TEXT NOT NULL DEFAULT 'ACTIVE'
    CHECK (alert_status IN ('ACTIVE','PAUSED','TRIGGERED','EXPIRED')),
  notification_preference TEXT NOT NULL DEFAULT 'IN_APP' CHECK (notification_preference IN ('IN_APP','IN_APP_AND_BROWSER')),
  created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, expires_at DATETIME,
  triggered_at DATETIME, last_evaluated_price DECIMAL(12,2), last_evaluated_value DECIMAL(14,4),
  last_evaluated_at DATETIME, last_quote_time DATETIME, last_session_date DATE);
CREATE INDEX IF NOT EXISTS idx_alerts_eval ON alerts(alert_status, company_id);
CREATE INDEX IF NOT EXISTS idx_alerts_user ON alerts(user_id, alert_status);
CREATE TABLE IF NOT EXISTS alert_triggers (
  trigger_id INTEGER PRIMARY KEY, alert_id INTEGER NOT NULL REFERENCES alerts(alert_id) ON DELETE CASCADE,
  dedupe_key TEXT NOT NULL, trigger_price DECIMAL(12,2) NOT NULL, previous_price DECIMAL(12,2),
  quote_time DATETIME NOT NULL, triggered_at DATETIME NOT NULL, UNIQUE(alert_id, dedupe_key));
CREATE TABLE IF NOT EXISTS notifications (
  notification_id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(user_id),
  alert_id INTEGER REFERENCES alerts(alert_id) ON DELETE SET NULL,
  trigger_id INTEGER UNIQUE REFERENCES alert_triggers(trigger_id) ON DELETE SET NULL,
  title TEXT NOT NULL, message TEXT NOT NULL, notification_type TEXT NOT NULL DEFAULT 'ALERT',
  is_read INTEGER NOT NULL DEFAULT 0, created_at DATETIME NOT NULL, browser_push INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, is_read, created_at);

-- ---------- NEW: migration 003 (competitions) ----------
CREATE TABLE IF NOT EXISTS competitions (
  competition_id INTEGER PRIMARY KEY, competition_name TEXT NOT NULL, description TEXT,
  creator_user_id INTEGER NOT NULL REFERENCES users(user_id),
  starting_balance DECIMAL(14,2) NOT NULL CHECK (starting_balance > 0),
  start_date DATETIME NOT NULL, end_date DATETIME NOT NULL, max_participants INTEGER CHECK (max_participants > 0),
  competition_type TEXT NOT NULL DEFAULT 'PUBLIC' CHECK (competition_type IN ('PUBLIC','PRIVATE')),
  invitation_code_hash TEXT UNIQUE, allow_late_join INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'SCHEDULED' CHECK (status IN ('SCHEDULED','CANCELLED')),
  created_at DATETIME NOT NULL, CHECK (end_date > start_date));
CREATE TABLE IF NOT EXISTS competition_participants (
  participant_id INTEGER PRIMARY KEY, competition_id INTEGER NOT NULL REFERENCES competitions(competition_id),
  user_id INTEGER NOT NULL REFERENCES users(user_id), joined_at DATETIME NOT NULL,
  starting_balance DECIMAL(14,2) NOT NULL,
  participant_status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (participant_status IN ('ACTIVE','WITHDRAWN','DISQUALIFIED')),
  UNIQUE(competition_id, user_id));
CREATE TABLE IF NOT EXISTS competition_portfolios (
  competition_portfolio_id INTEGER PRIMARY KEY, competition_id INTEGER NOT NULL REFERENCES competitions(competition_id),
  user_id INTEGER NOT NULL REFERENCES users(user_id), cash_balance DECIMAL(14,2) NOT NULL CHECK (cash_balance >= 0),
  created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, UNIQUE(competition_id, user_id));
CREATE TABLE IF NOT EXISTS competition_holdings (
  holding_id INTEGER PRIMARY KEY,
  competition_portfolio_id INTEGER NOT NULL REFERENCES competition_portfolios(competition_portfolio_id),
  company_id INTEGER NOT NULL REFERENCES companies(company_id), quantity INTEGER NOT NULL CHECK (quantity > 0),
  average_buy_price DECIMAL(12,2) NOT NULL, updated_at DATETIME NOT NULL, UNIQUE(competition_portfolio_id, company_id));
CREATE TABLE IF NOT EXISTS competition_transactions (
  transaction_id INTEGER PRIMARY KEY,
  competition_portfolio_id INTEGER NOT NULL REFERENCES competition_portfolios(competition_portfolio_id),
  company_id INTEGER NOT NULL REFERENCES companies(company_id),
  transaction_type TEXT NOT NULL CHECK (transaction_type IN ('BUY','SELL')),
  quantity INTEGER NOT NULL CHECK (quantity > 0), price_per_share DECIMAL(12,2) NOT NULL,
  total_amount DECIMAL(14,2) NOT NULL, transaction_time DATETIME NOT NULL);
CREATE INDEX IF NOT EXISTS idx_ctx_portfolio ON competition_transactions(competition_portfolio_id, transaction_time);
CREATE TABLE IF NOT EXISTS competition_purchase_lots (
  lot_id INTEGER PRIMARY KEY,
  competition_portfolio_id INTEGER NOT NULL REFERENCES competition_portfolios(competition_portfolio_id),
  company_id INTEGER NOT NULL REFERENCES companies(company_id),
  buy_transaction_id INTEGER UNIQUE REFERENCES competition_transactions(transaction_id),
  purchase_price DECIMAL(12,2) NOT NULL CHECK (purchase_price > 0),
  original_quantity INTEGER NOT NULL CHECK (original_quantity > 0),
  remaining_quantity INTEGER NOT NULL CHECK (remaining_quantity >= 0 AND remaining_quantity <= original_quantity),
  purchase_timestamp DATETIME NOT NULL,
  lot_status TEXT NOT NULL DEFAULT 'OPEN' CHECK (lot_status IN ('OPEN','PARTIALLY_SOLD','CLOSED')),
  source TEXT NOT NULL DEFAULT 'TRADE' CHECK (source IN ('TRADE','BACKFILL_OPENING')),
  updated_at DATETIME NOT NULL);
CREATE INDEX IF NOT EXISTS idx_clots_fifo ON competition_purchase_lots(competition_portfolio_id, company_id, remaining_quantity, purchase_timestamp, lot_id);
CREATE TABLE IF NOT EXISTS competition_lot_sale_allocations (
  allocation_id INTEGER PRIMARY KEY,
  sell_transaction_id INTEGER NOT NULL REFERENCES competition_transactions(transaction_id),
  lot_id INTEGER NOT NULL REFERENCES competition_purchase_lots(lot_id),
  quantity INTEGER NOT NULL CHECK (quantity > 0), purchase_price DECIMAL(12,2) NOT NULL,
  sell_price DECIMAL(12,2) NOT NULL, cost_basis DECIMAL(14,2) NOT NULL, proceeds DECIMAL(14,2) NOT NULL,
  realized_pl DECIMAL(14,2) NOT NULL, allocated_at DATETIME NOT NULL, UNIQUE(sell_transaction_id, lot_id));
CREATE INDEX IF NOT EXISTS idx_calloc_lot ON competition_lot_sale_allocations(lot_id);
