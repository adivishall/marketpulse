# Backend handoff: what the new frontend needs

The frontend in `../frontend` now has **My Portfolio → Individual Trade Performance**, **Smart Alerts** (with a
notification centre) and the **Trading Arena**. They call the endpoints in [`API_CONTRACT.md`](API_CONTRACT.md).

This folder has everything needed to support them in the real Flask + MySQL backend:

| Path | What it is |
|---|---|
| `migrations/001_purchase_lots_fifo.sql` | `user_roles`, `purchase_lots`, `lot_sale_allocations` |
| `migrations/002_smart_alerts.sql` | `alerts`, `alert_triggers`, `notifications` |
| `migrations/003_trading_arena.sql` | `competitions`, `competition_participants`, `competition_portfolios`, `competition_holdings`, `competition_transactions`, `competition_purchase_lots`, `competition_lot_sale_allocations` |
| `API_CONTRACT.md` | every request/response the UI uses |
| `reference/mp/` | a **working reference implementation** (Flask blueprint + services) |
| `reference/tests/` | 23 pytest tests: FIFO maths, alert crossings, join rules, leaderboard, authorization |

The migrations are **additive only**: they create new tables and never alter or delete existing ones.
They were run against MySQL 9.7 (twice, to confirm they're safe to re-run) on a stand-in copy of the existing tables,
and the CHECK constraints were confirmed to reject bad rows.

## 1. Run the migrations

1. Back up the database.
2. Open each `.sql` file and check the FK column types match your existing keys (`SHOW CREATE TABLE users;` etc.).
   The files assume `INT` for `users.user_id`, `portfolios.portfolio_id`, `companies.company_id`, `transactions.transaction_id`.
3. Run them in order:
   ```bash
   mysql -u <user> -p <database> < migrations/001_purchase_lots_fifo.sql
   mysql -u <user> -p <database> < migrations/002_smart_alerts.sql
   mysql -u <user> -p <database> < migrations/003_trading_arena.sql
   ```
4. Give someone the admin role so they can create competitions:
   `INSERT INTO user_roles (user_id, role) VALUES (<id>, 'admin');`

## 2. Backfill lots for trades made before the migration

`reference/mp/backfill.py` replays each portfolio's existing `transactions` in time order (BUY → lot, SELL → FIFO
allocation). It adds an "opening balance" lot only where `holdings` shows more shares than the trades explain, and
reports anything it can't reconcile. It does not modify cash or holdings.
```bash
pip install mysql-connector-python
cd reference
MP_MYSQL_USER=... MP_MYSQL_PASSWORD=... MP_MYSQL_DATABASE=... python -m mp.backfill --dry-run
MP_MYSQL_USER=... MP_MYSQL_PASSWORD=... MP_MYSQL_DATABASE=... python -m mp.backfill
```

## 3. Wire the endpoints into the real Flask app

The fastest route is to reuse the reference code directly:

```python
from mp.db import DB
from mp.routes import features_bp
from mp import auth as mp_auth

app.register_blueprint(features_bp)

@app.before_request
def mp_db():
    g.db = DB(get_mysql_connection(), "mysql")   # your existing connection (mysql-connector or PyMySQL)
```

- **Placeholders/locking:** service SQL uses `?`; the `DB` wrapper turns it into `%s` and adds `FOR UPDATE` on MySQL.
  With mysql-connector, open the connection with `autocommit=False`.
- **Table names:** all price reads go through `mp/market.py` (`quotes` for the latest quote, `stock_prices` for daily
  history). If your tables or columns are named differently, change only that file.
  The personal ledger assumes `portfolios(portfolio_id, user_id, cash_balance, updated_at)`,
  `holdings(portfolio_id, company_id, quantity, average_buy_price, updated_at)` and
  `transactions(portfolio_id, company_id, transaction_type, quantity, price_per_share, total_amount, transaction_time)`;
  adjust `PERSONAL` in `mp/ledger.py` or add the missing column (for example `updated_at`) if yours differ.
- **Existing buy/sell code:** route it through `ledger.execute_trade(...)` (or call it from your existing endpoint),
  otherwise new trades won't create lots and the trade-performance page will drift from holdings.
- **Plugging in your auth:** `mp/auth.py` is a dev token system. Replace `current_user()` so it returns
  `{"user_id", "username", "roles"}` from your login (session or token); `login_required` and every service only
  use that dict. If you keep cookie sessions, change `fetch` in `frontend/js/api.js` to send `credentials: "include"`
  and enable CORS with credentials for the frontend's origin.

## 4. Hook alerts into the market-data updater

After the yfinance updater **commits** new quotes:
```python
from mp.alerts import evaluate_alerts
evaluate_alerts(DB(conn, "mysql"), company_ids=updated_ids)   # returns stats; safe to call repeatedly
```
It skips quotes older than `market.SETTINGS.max_quote_age_minutes` (default 30; set it to match your updater's
interval) and never fires twice for the same quote or threshold.
If you can't touch the updater, schedule `POST /api/admin/alerts/evaluate` (admin token) every minute instead.

## Try the reference server locally

```bash
cd backend-handoff/reference
pip install -r requirements.txt
python -m mp.app                 # http://127.0.0.1:5000 (macOS: AirPlay uses 5000, so use PORT=5050)
python -m pytest -q              # 23 tests
```
It creates `dev.sqlite3` with **synthetic** prices and dev accounts, and serves the frontend on the same origin.
A background "ticker" moves prices every 20 s and runs alert evaluation, imitating the real updater.

| User | Password | Notes |
|---|---|---|
| `admin` | `admin12345` | admin: can create competitions |
| `demo` | `demo12345` | sample lots (incl. the TCS 3-lot example), alerts, 3 competitions |
| `asha`, `rohan`, `meera`, `kabir`, `zoya` | `player12345` | competition opponents |

Delete `dev.sqlite3` to reset. Set `MP_SECRET_KEY` in production (it signs invitation-code hashes).
