-- =====================================================================
-- MarketPulse migration 003: Trading Arena (virtual competitions)
-- MySQL 8.0.16+. Additive only. Same INT-key assumption as 001.
-- Competition money lives ONLY in competition_* tables; nothing here
-- references portfolios/holdings/transactions, so a competition trade can
-- never change the personal portfolio.
-- =====================================================================

CREATE TABLE IF NOT EXISTS competitions (
  competition_id        INT NOT NULL AUTO_INCREMENT,
  competition_name      VARCHAR(80) NOT NULL,
  description           VARCHAR(1000) NULL,
  creator_user_id       INT NOT NULL,
  starting_balance      DECIMAL(14,2) NOT NULL,
  start_date            DATETIME NOT NULL,          -- UTC
  end_date              DATETIME NOT NULL,          -- UTC
  max_participants      INT NULL,                   -- NULL = no limit
  competition_type      ENUM('PUBLIC','PRIVATE') NOT NULL DEFAULT 'PUBLIC',
  invitation_code_hash  CHAR(64) NULL,              -- HMAC-SHA256(server secret, code); plaintext never stored
  allow_late_join       TINYINT(1) NOT NULL DEFAULT 0,
  status                ENUM('SCHEDULED','CANCELLED') NOT NULL DEFAULT 'SCHEDULED',
                        -- UPCOMING / ACTIVE / COMPLETED are derived from the dates at read time
  created_at            DATETIME NOT NULL,
  PRIMARY KEY (competition_id),
  UNIQUE KEY uq_comp_code (invitation_code_hash),
  KEY idx_comp_dates (start_date, end_date),
  CONSTRAINT fk_comp_creator FOREIGN KEY (creator_user_id) REFERENCES users(user_id),
  CONSTRAINT chk_comp_dates  CHECK (end_date > start_date),
  CONSTRAINT chk_comp_bal    CHECK (starting_balance > 0),
  CONSTRAINT chk_comp_max    CHECK (max_participants IS NULL OR max_participants > 0),
  CONSTRAINT chk_comp_code   CHECK ((competition_type = 'PRIVATE') = (invitation_code_hash IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS competition_participants (
  participant_id      INT NOT NULL AUTO_INCREMENT,
  competition_id      INT NOT NULL,
  user_id             INT NOT NULL,
  joined_at           DATETIME NOT NULL,
  starting_balance    DECIMAL(14,2) NOT NULL,
  participant_status  ENUM('ACTIVE','WITHDRAWN','DISQUALIFIED') NOT NULL DEFAULT 'ACTIVE',
  PRIMARY KEY (participant_id),
  UNIQUE KEY uq_participant (competition_id, user_id),     -- can't join twice
  KEY idx_participant_user (user_id),
  CONSTRAINT fk_part_comp FOREIGN KEY (competition_id) REFERENCES competitions(competition_id),
  CONSTRAINT fk_part_user FOREIGN KEY (user_id) REFERENCES users(user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS competition_portfolios (
  competition_portfolio_id  INT NOT NULL AUTO_INCREMENT,
  competition_id            INT NOT NULL,
  user_id                   INT NOT NULL,
  cash_balance              DECIMAL(14,2) NOT NULL,
  created_at                DATETIME NOT NULL,
  updated_at                DATETIME NOT NULL,
  PRIMARY KEY (competition_portfolio_id),
  UNIQUE KEY uq_comp_portfolio (competition_id, user_id),
  CONSTRAINT fk_cpf_participant FOREIGN KEY (competition_id, user_id)
    REFERENCES competition_participants(competition_id, user_id),
  CONSTRAINT chk_cpf_cash CHECK (cash_balance >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS competition_holdings (
  holding_id                INT NOT NULL AUTO_INCREMENT,
  competition_portfolio_id  INT NOT NULL,
  company_id                INT NOT NULL,
  quantity                  INT NOT NULL,
  average_buy_price         DECIMAL(12,2) NOT NULL,     -- cost of remaining FIFO lots / quantity
  updated_at                DATETIME NOT NULL,
  PRIMARY KEY (holding_id),
  UNIQUE KEY uq_chold (competition_portfolio_id, company_id),
  CONSTRAINT fk_chold_pf      FOREIGN KEY (competition_portfolio_id) REFERENCES competition_portfolios(competition_portfolio_id),
  CONSTRAINT fk_chold_company FOREIGN KEY (company_id) REFERENCES companies(company_id),
  CONSTRAINT chk_chold_qty    CHECK (quantity > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS competition_transactions (
  transaction_id            INT NOT NULL AUTO_INCREMENT,
  competition_portfolio_id  INT NOT NULL,
  company_id                INT NOT NULL,
  transaction_type          ENUM('BUY','SELL') NOT NULL,
  quantity                  INT NOT NULL,
  price_per_share           DECIMAL(12,2) NOT NULL,
  total_amount              DECIMAL(14,2) NOT NULL,
  transaction_time          DATETIME NOT NULL,
  PRIMARY KEY (transaction_id),
  KEY idx_ctx_pf_time (competition_portfolio_id, transaction_time),
  CONSTRAINT fk_ctx_pf      FOREIGN KEY (competition_portfolio_id) REFERENCES competition_portfolios(competition_portfolio_id),
  CONSTRAINT fk_ctx_company FOREIGN KEY (company_id) REFERENCES companies(company_id),
  CONSTRAINT chk_ctx_qty    CHECK (quantity > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- FIFO lots for competition portfolios: same shape and rules as purchase_lots.
CREATE TABLE IF NOT EXISTS competition_purchase_lots (
  lot_id                    INT NOT NULL AUTO_INCREMENT,
  competition_portfolio_id  INT NOT NULL,
  company_id                INT NOT NULL,
  buy_transaction_id        INT NULL,
  purchase_price            DECIMAL(12,2) NOT NULL,
  original_quantity         INT NOT NULL,
  remaining_quantity        INT NOT NULL,
  purchase_timestamp        DATETIME NOT NULL,
  lot_status                ENUM('OPEN','PARTIALLY_SOLD','CLOSED') NOT NULL DEFAULT 'OPEN',
  source                    ENUM('TRADE','BACKFILL_OPENING') NOT NULL DEFAULT 'TRADE',
  updated_at                DATETIME NOT NULL,
  PRIMARY KEY (lot_id),
  UNIQUE KEY uq_clots_buy_tx (buy_transaction_id),
  KEY idx_clots_fifo (competition_portfolio_id, company_id, remaining_quantity, purchase_timestamp, lot_id),
  CONSTRAINT fk_clots_pf      FOREIGN KEY (competition_portfolio_id) REFERENCES competition_portfolios(competition_portfolio_id),
  CONSTRAINT fk_clots_company FOREIGN KEY (company_id) REFERENCES companies(company_id),
  CONSTRAINT fk_clots_buy_tx  FOREIGN KEY (buy_transaction_id) REFERENCES competition_transactions(transaction_id),
  CONSTRAINT chk_clots_price  CHECK (purchase_price > 0),
  CONSTRAINT chk_clots_qty    CHECK (original_quantity > 0 AND remaining_quantity >= 0
                                     AND remaining_quantity <= original_quantity),
  CONSTRAINT chk_clots_status CHECK ((lot_status = 'CLOSED') = (remaining_quantity = 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS competition_lot_sale_allocations (
  allocation_id        INT NOT NULL AUTO_INCREMENT,
  sell_transaction_id  INT NOT NULL,
  lot_id               INT NOT NULL,
  quantity             INT NOT NULL,
  purchase_price       DECIMAL(12,2) NOT NULL,
  sell_price           DECIMAL(12,2) NOT NULL,
  cost_basis           DECIMAL(14,2) NOT NULL,
  proceeds             DECIMAL(14,2) NOT NULL,
  realized_pl          DECIMAL(14,2) NOT NULL,
  allocated_at         DATETIME NOT NULL,
  PRIMARY KEY (allocation_id),
  UNIQUE KEY uq_calloc_sell_lot (sell_transaction_id, lot_id),
  KEY idx_calloc_lot (lot_id),
  CONSTRAINT fk_calloc_sell_tx FOREIGN KEY (sell_transaction_id) REFERENCES competition_transactions(transaction_id),
  CONSTRAINT fk_calloc_lot     FOREIGN KEY (lot_id) REFERENCES competition_purchase_lots(lot_id),
  CONSTRAINT chk_calloc_qty    CHECK (quantity > 0),
  CONSTRAINT chk_calloc_pl     CHECK (realized_pl = proceeds - cost_basis)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
