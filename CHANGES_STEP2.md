# Step 2 changes (Priority 1 fixes)

No database tables were added or changed, and no data was reset. Every change was tested against a copy of
`course_project_backup.sql` on MySQL 9.7 with the real Flask backend and the frontend in live mode.

## Backend

| File | Change |
|---|---|
| `backend/app.py` | **New:** `GET /api/portfolio/lots` and `GET /api/portfolio/lots/<lot_id>` (Individual Trade Performance). Purchases are rebuilt from `transactions` exactly like the existing sell route: each BUY is a lot (`lot_id` = its `transaction_id`), each SELL uses the oldest lots first. The detail route also lists the sales that used the lot. |
| `backend/app.py` | Price times (`current_quotes.last_updated`) are now returned as UTC with a `Z`, like every other time. Before, the order ticket showed prices 5.5 hours in the future and the 30-minute stale rule allowed about 6 hours. |
| `backend/app.py` | Unknown `/api/...` routes return JSON `{"error": {"code": "NOT_AVAILABLE", ...}}` with status 404, and browser pre-flight (OPTIONS) requests are answered for every path. The frontend used to show a misleading "CORS" error for missing routes. |
| `backend/app.py` | Database settings come from `db_config.py`. The secret key comes from `FLASK_SECRET_KEY` (a random key is used, with a warning, if it is missing). `debug` is off unless `FLASK_DEBUG=1`; the port comes from `PORT` (default 5000). |
| `backend/db_config.py` | **New.** Reads `backend/.env` (or real environment variables) and builds the MySQL settings. Stops with a clear message if `DB_PASSWORD` is not set. |
| `backend/.env.example` | **New.** Template for `backend/.env`. |
| `backend/.gitignore` | **New.** Keeps `.env`, virtual environments and `__pycache__` out of git. |
| `backend/update_quote.py` | Uses `db_config`; saves `last_updated` in UTC. |
| `backend/update_stock_prices.py`, `backend/testconnection.py` | Use `db_config` instead of a password written in the file. |
| `apppy.txt` | Old copy of the backend; the password in it was removed. It is not used by anything. |

The MySQL password no longer appears in any file. **Change the MySQL root password** if the old one was
used anywhere else, because it was shared in earlier ZIPs.

## Frontend

| File | Change |
|---|---|
| `src/config.ts`, `src/vite-env.d.ts` | New setting `VITE_DISABLED_FEATURES` (comma list of `alerts`, `arena`, `notifications`). |
| `src/main.ts`, `src/router.ts`, `src/components/authUi.ts` | Disabled features are left out: no nav links, no bell, no polling, and their URLs open the overview instead. |
| `.env.local`, `.env.example` | `VITE_DISABLED_FEATURES=alerts,arena,notifications` for live mode. |
| `.env.mock` | `VITE_DISABLED_FEATURES=` so demo mode still shows every feature. |

## Checks run

- Lots endpoints against the portfolio after mixed buys and sells at different prices: remaining shares,
  realized P/L (90.20) and unrealized P/L (120.00) matched `/api/portfolio` exactly, and each lot's sale
  allocations matched the allocations returned when the sale was placed.
- Browser walk-through in live mode: sign in, buy, sell across two purchases, trade-performance tab and lot
  detail, transactions, status page. No error banners; price time shown correctly in local time.
- Frontend: type check, lint, 17/17 unit tests, production build and demo build. Backend: all Python files compile.

# Step 3: watchlist (Priority 2)

Uses the existing `watchlist` table (primary key `user_id, company_id`); no schema change.

| File | Change |
|---|---|
| `backend/app.py` | **New:** `GET /api/watchlist` (the user's stocks, newest first), `POST /api/watchlist` with `{"company_id": n}` (201 when added, 200 when it was already there, 404 for an unknown company), `DELETE /api/watchlist/<company_id>` (404 `NOT_IN_WATCHLIST` if it was not watched). All need sign-in. |
| `frontend/src/types/models.ts`, `src/api/contract.ts`, `src/api/http.ts` | `WatchlistItem` type and the three calls. |
| `frontend/src/api/mock/mockApi.ts` | Demo-mode watchlist (the demo account starts with HDFCBANK, ITC, SUNPHARMA). |
| `frontend/src/state/watchlist.ts` | **New.** Loads the watchlist on sign-in, clears it on sign-out; a star changes at once and is undone if the server refuses. |
| `frontend/index.html`, `src/pages/overview.ts`, `src/styles/features.css` | A ☆ button on every market-watch row, a "☆ Watchlist (n)" filter next to the sector filter, and an "Add to watchlist" button on the company page. Signed-out users are asked to sign in. |
| `frontend/tests/mockApi.test.ts` | New watchlist test (18 tests in total). |

Checked: API (add, add again, unknown company, bad input, list, remove, remove again, no token); browser in live mode
(star, filter, company page, reload, sign-out) and in demo mode; no horizontal overflow at 1440, 1024 and 375 px;
type check, lint, 18/18 tests, production and demo builds.

# Step 4: smart alerts, notifications and the Trading Arena

The frontend already had these screens; their backend routes were missing. The backend now has them.

| File | Change |
|---|---|
| `backend/migrations/004_alerts_notifications_competitions.sql` | **New, additive.** 11 tables: `user_roles`, `alerts`, `alert_triggers`, `notifications`, `competitions`, `competition_participants`, `competition_portfolios`, `competition_holdings`, `competition_transactions`, `competition_purchase_lots`, `competition_lot_sale_allocations`. CHECK, UNIQUE and foreign-key rules included. Re-runnable; records itself in `schema_migrations`. Existing tables and rows are not touched. |
| `backend/mp/` | **New package.** `alerts.py` (alert rules: fire on a real crossing between two fresh quotes, never twice; pause/resume; notifications), `competitions.py` (create, join, invitation codes stored as HMAC hashes, leaderboard), `ledger.py` (FIFO trading for competition portfolios), `market.py` (reads `current_quotes` and `stock_prices`), `db.py`, `errors.py`, `routes.py` (all routes below). |
| `backend/app.py` | Registers the new routes; login, register and `/api/auth/me` now return the user's roles from `user_roles` (empty before migration 004). |
| `backend/update_quote.py` | Checks alerts after every update; new `--every N` mode keeps prices fresh during a demo. Single run behaves as before. |
| `backend/make_admin.py` | **New.** `python make_admin.py <username>` gives an account the admin role. |
| `frontend/.env.local`, `frontend/.env.example` | All features shown again (`VITE_DISABLED_FEATURES=` empty). |

New routes (all need sign-in): `GET/POST /api/alerts`, `GET/PATCH/DELETE /api/alerts/<id>`,
`POST /api/alerts/<id>/pause|resume|reactivate`, `POST /api/admin/alerts/evaluate` (admin),
`GET /api/notifications`, `POST /api/notifications/<id>/read`, `POST /api/notifications/read-all`,
`GET/POST /api/competitions`, `POST /api/competitions/join-by-code`, `GET /api/competitions/<id>`,
`POST /api/competitions/<id>/join`, `POST /api/competitions/<id>/invitation-code`,
`GET /api/competitions/<id>/leaderboard`, `GET /api/competitions/<id>/portfolio`,
`POST /api/competitions/<id>/trades` and `/trades/preview`, `GET /api/competitions/<id>/transactions`,
`GET /api/competitions/<id>/lots` and `/lots/<lot_id>`.

If migration 004 has not been run, these routes answer `503 MIGRATION_REQUIRED` instead of crashing.

Checked on a fresh copy of `course_project_backup.sql` (MySQL 9.7) with migration 004 applied twice:
55/55 API checks (existing features, alerts with a real evaluation, notifications, admin-only actions,
competition create/join/code/trade/FIFO/leaderboard, personal portfolio untouched by competition trades);
browser walk-through of every page in live mode; competition trade preview equal to the executed result;
`update_quote.py --every 15` running three cycles with alert checks.
