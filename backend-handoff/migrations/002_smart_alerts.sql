-- =====================================================================
-- MarketPulse migration 002: Smart price alerts + in-app notifications
-- MySQL 8.0.16+. Additive only. Same INT-key assumption as 001.
-- =====================================================================

CREATE TABLE IF NOT EXISTS alerts (
  alert_id                INT NOT NULL AUTO_INCREMENT,
  user_id                 INT NOT NULL,
  company_id              INT NOT NULL,
  alert_type              ENUM('PRICE_ABOVE','PRICE_BELOW','PCT_CHANGE','DAY_HIGH','DAY_LOW') NOT NULL,
  target_value            DECIMAL(12,2) NULL,     -- price (₹) or percentage; NULL for DAY_HIGH/DAY_LOW
  reference_price         DECIMAL(12,2) NULL,     -- PCT_CHANGE + SINCE_CREATED: price at creation
  reference_period        ENUM('PREV_CLOSE','SINCE_CREATED','SESSION') NULL,
  description             VARCHAR(200) NULL,
  alert_status            ENUM('ACTIVE','PAUSED','TRIGGERED','EXPIRED') NOT NULL DEFAULT 'ACTIVE',
  notification_preference ENUM('IN_APP','IN_APP_AND_BROWSER') NOT NULL DEFAULT 'IN_APP',
  created_at              DATETIME NOT NULL,
  updated_at              DATETIME NOT NULL,
  expires_at              DATETIME NULL,
  triggered_at            DATETIME NULL,
  -- crossing-detection state (advanced only by fresh, newer quotes)
  last_evaluated_price    DECIMAL(12,2) NULL,
  last_evaluated_value    DECIMAL(14,4) NULL,     -- price, % change, or day high/low depending on type
  last_evaluated_at       DATETIME NULL,
  last_quote_time         DATETIME NULL,          -- quote timestamp last evaluated (skip same quote twice)
  last_session_date       DATE NULL,              -- IST trading date of that quote
  PRIMARY KEY (alert_id),
  KEY idx_alerts_eval (alert_status, company_id),
  KEY idx_alerts_user (user_id, alert_status),
  CONSTRAINT fk_alerts_user    FOREIGN KEY (user_id)    REFERENCES users(user_id) ON DELETE CASCADE,
  CONSTRAINT fk_alerts_company FOREIGN KEY (company_id) REFERENCES companies(company_id),
  CONSTRAINT chk_alerts_target CHECK (
    (alert_type IN ('PRICE_ABOVE','PRICE_BELOW') AND target_value > 0) OR
    (alert_type = 'PCT_CHANGE' AND target_value <> 0 AND target_value BETWEEN -100 AND 100) OR
    (alert_type IN ('DAY_HIGH','DAY_LOW')))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- One row per genuine trigger. UNIQUE(alert_id, dedupe_key) guarantees the
-- same trigger can never be recorded twice, even if two evaluators race.
--   dedupe_key = 'once'                 for one-shot alerts
--   dedupe_key = 'session:YYYY-MM-DD'   for DAY_HIGH / DAY_LOW (max once per session)
CREATE TABLE IF NOT EXISTS alert_triggers (
  trigger_id      INT NOT NULL AUTO_INCREMENT,
  alert_id        INT NOT NULL,
  dedupe_key      VARCHAR(40) NOT NULL,
  trigger_price   DECIMAL(12,2) NOT NULL,
  previous_price  DECIMAL(12,2) NULL,
  quote_time      DATETIME NOT NULL,
  triggered_at    DATETIME NOT NULL,
  PRIMARY KEY (trigger_id),
  UNIQUE KEY uq_trigger_dedupe (alert_id, dedupe_key),
  CONSTRAINT fk_trigger_alert FOREIGN KEY (alert_id) REFERENCES alerts(alert_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS notifications (
  notification_id    INT NOT NULL AUTO_INCREMENT,
  user_id            INT NOT NULL,
  alert_id           INT NULL,
  trigger_id         INT NULL,
  title              VARCHAR(160) NOT NULL,
  message            VARCHAR(500) NOT NULL,
  notification_type  ENUM('ALERT','COMPETITION','SYSTEM') NOT NULL DEFAULT 'ALERT',
  is_read            TINYINT(1) NOT NULL DEFAULT 0,
  browser_push       TINYINT(1) NOT NULL DEFAULT 0,   -- frontend may show a browser notification
  created_at         DATETIME NOT NULL,
  PRIMARY KEY (notification_id),
  UNIQUE KEY uq_notif_trigger (trigger_id),            -- one notification per trigger
  KEY idx_notif_user (user_id, is_read, created_at),
  CONSTRAINT fk_notif_user    FOREIGN KEY (user_id)    REFERENCES users(user_id) ON DELETE CASCADE,
  CONSTRAINT fk_notif_alert   FOREIGN KEY (alert_id)   REFERENCES alerts(alert_id) ON DELETE SET NULL,
  CONSTRAINT fk_notif_trigger FOREIGN KEY (trigger_id) REFERENCES alert_triggers(trigger_id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
