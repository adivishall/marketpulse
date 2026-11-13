-- =====================================================================
-- MarketPulse migration 001: FIFO purchase lots + roles
-- MySQL 8.0.16+ (CHECK constraints enforced). Additive only: no existing
-- table is dropped or altered, no existing row is changed.
--
-- BEFORE RUNNING: these FKs assume the existing primary keys are
--   users.user_id, portfolios.portfolio_id, companies.company_id,
--   transactions.transaction_id   -- all INT (signed).
-- Check with SHOW CREATE TABLE and change the INT columns below to match
-- exactly (e.g. INT UNSIGNED / BIGINT), otherwise the FKs will fail.
--
-- AFTER RUNNING: run `python -m mp.backfill` (see README) once, to build
-- lots for trades that happened before this migration.
-- =====================================================================

CREATE TABLE IF NOT EXISTS user_roles (
  user_id     INT NOT NULL,
  role        ENUM('admin','competition_creator') NOT NULL,
  granted_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, role),
  CONSTRAINT fk_user_roles_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- One row per BUY. remaining_quantity goes down as FIFO sells consume it.
CREATE TABLE IF NOT EXISTS purchase_lots (
  lot_id              INT NOT NULL AUTO_INCREMENT,
  portfolio_id        INT NOT NULL,
  company_id          INT NOT NULL,
  buy_transaction_id  INT NULL,            -- NULL only for BACKFILL_OPENING lots
  purchase_price      DECIMAL(12,2) NOT NULL,
  original_quantity   INT NOT NULL,
  remaining_quantity  INT NOT NULL,
  purchase_timestamp  DATETIME NOT NULL,
  lot_status          ENUM('OPEN','PARTIALLY_SOLD','CLOSED') NOT NULL DEFAULT 'OPEN',
  source              ENUM('TRADE','BACKFILL_OPENING') NOT NULL DEFAULT 'TRADE',
  updated_at          DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (lot_id),
  UNIQUE KEY uq_lots_buy_tx (buy_transaction_id),
  KEY idx_lots_fifo (portfolio_id, company_id, remaining_quantity, purchase_timestamp, lot_id),
  KEY idx_lots_company (company_id),
  CONSTRAINT fk_lots_portfolio FOREIGN KEY (portfolio_id) REFERENCES portfolios(portfolio_id),
  CONSTRAINT fk_lots_company   FOREIGN KEY (company_id)   REFERENCES companies(company_id),
  CONSTRAINT fk_lots_buy_tx    FOREIGN KEY (buy_transaction_id) REFERENCES transactions(transaction_id),
  CONSTRAINT chk_lots_price    CHECK (purchase_price > 0),
  CONSTRAINT chk_lots_qty      CHECK (original_quantity > 0 AND remaining_quantity >= 0
                                      AND remaining_quantity <= original_quantity),
  CONSTRAINT chk_lots_status   CHECK ((lot_status = 'CLOSED') = (remaining_quantity = 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Which lots each SELL consumed (one row per lot touched) + realized P/L.
CREATE TABLE IF NOT EXISTS lot_sale_allocations (
  allocation_id        INT NOT NULL AUTO_INCREMENT,
  sell_transaction_id  INT NOT NULL,
  lot_id               INT NOT NULL,
  quantity             INT NOT NULL,
  purchase_price       DECIMAL(12,2) NOT NULL,
  sell_price           DECIMAL(12,2) NOT NULL,
  cost_basis           DECIMAL(14,2) NOT NULL,   -- quantity * purchase_price
  proceeds             DECIMAL(14,2) NOT NULL,   -- quantity * sell_price
  realized_pl          DECIMAL(14,2) NOT NULL,   -- proceeds - cost_basis
  allocated_at         DATETIME NOT NULL,
  PRIMARY KEY (allocation_id),
  UNIQUE KEY uq_alloc_sell_lot (sell_transaction_id, lot_id),
  KEY idx_alloc_lot (lot_id),
  CONSTRAINT fk_alloc_sell_tx FOREIGN KEY (sell_transaction_id) REFERENCES transactions(transaction_id),
  CONSTRAINT fk_alloc_lot     FOREIGN KEY (lot_id) REFERENCES purchase_lots(lot_id),
  CONSTRAINT chk_alloc_qty    CHECK (quantity > 0),
  CONSTRAINT chk_alloc_pl     CHECK (realized_pl = proceeds - cost_basis)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Optional: make someone an admin (can create competitions):
-- INSERT INTO user_roles (user_id, role) VALUES (<your user_id>, 'admin');
