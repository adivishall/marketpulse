# MarketPulse

**A virtual stock trading and analysis platform for NSE companies.** Practise trading with ₹1,00,000 of virtual cash, see the profit on every single purchase (not just an average), set price alerts, and compete with friends in trading competitions.

Built for our Database Management Systems course project at VIT Pune. Flask and MySQL on the backend, TypeScript and Vite on the frontend, with live prices from Yahoo Finance.

![Market overview](docs/screenshots/overview.png)

> All money is virtual. Nothing here is investment advice, and no real orders are ever placed.

## Contents

- [Features](#features)
- [Screenshots](#screenshots)
- [How it works](#how-it-works)
- [Getting started](#getting-started)
- [Database](#database)
- [API](#api)
- [Testing](#testing)
- [Project structure](#project-structure)
- [Team](#team)

## Features

| | |
|---|---|
| **Market data** | Latest NSE prices, market breadth, top gainer and loser, a page for each company with a 90-day chart, sector view. Prices refresh every minute. |
| **Watchlist** | Star the stocks you follow and filter the market table to just those. |
| **Virtual trading** | Buy and sell at the latest stored price. Every order runs as one database transaction, and orders on prices older than 30 minutes are refused. |
| **FIFO trade performance** | Each purchase is tracked on its own. Sales use your oldest shares first, and you can see the shares left, profit and status (open, partly sold, closed) of every purchase, and which sale used it. |
| **Smart Alerts** | Price above, price below, percentage move, new day high, new day low. An alert fires only when the price actually crosses the target, and never twice for the same crossing. |
| **Notifications** | A bell with one notification per alert trigger, plus read and read-all. |
| **Trading Arena** | Admins create public or private competitions. Each player gets a separate competition portfolio, and a live leaderboard ranks everyone by return. |
| **Demo mode** | `npm run dev:mock` runs the whole interface on built-in sample data, with no backend or database. It is clearly labelled DEMO MODE. |

## Screenshots

These screenshots use the built-in demo data.

| Individual trade performance | FIFO sell preview |
|---|---|
| ![Trade performance](docs/screenshots/trade-performance.png) | ![FIFO preview](docs/screenshots/fifo-sell-preview.png) |

| Smart Alerts | Trading Arena leaderboard |
|---|---|
| ![Smart Alerts](docs/screenshots/smart-alerts.png) | ![Leaderboard](docs/screenshots/arena-leaderboard.png) |

## How it works

```mermaid
flowchart TB
    YF[Yahoo Finance] -->|yfinance, every minute| UQ[update_quote.py]
    UQ -->|latest prices| DB[(MySQL)]
    UQ -->|after each update| AL[Alert check]
    AL --> DB
    WEB[Web app<br/>TypeScript + Vite + Chart.js] <-->|JSON over HTTP| API[Flask API<br/>app.py + mp/]
    API <--> DB
```

**FIFO, two ways.**
- **Personal portfolio.** Purchases are rebuilt from the existing `transactions` table. Every BUY is a lot. Every SELL uses the oldest lots first, replayed in time order. No new tables were needed, and the trading code that already worked stayed as it was.
- **Competitions.** These were new, so their purchases are stored in their own lot tables. CHECK, UNIQUE and foreign-key constraints make MySQL itself reject impossible states, such as selling more than you bought.

**Safe concurrent trading.** A trade locks the portfolio, price and holding rows with `SELECT ... FOR UPDATE` inside one transaction. Two sales of the same shares can never both succeed.

**Alerts that fire once.** The evaluator compares the price an alert saw last time with the new one, and fires only when the target is crossed. Each trigger is stored with a de-duplication key under a UNIQUE constraint, so even two evaluators running at the same moment record it once.

**Invitation codes.** Codes for private competitions are stored only as an HMAC-SHA-256 hash.

## Getting started

### Try it without a backend (demo mode)

You only need Node.js 18 or newer.

```bash
cd frontend
npm ci
npm run dev:mock
```

Open http://localhost:5173 and sign in as `demo` / `demo12345`, or as `admin` / `admin12345` to create competitions.

### Run the full app

**You need:** Python 3.10 or newer, MySQL 8 or newer, and Node.js 18 or newer.

MarketPulse runs on top of our existing `course_project` database (12 tables of companies, prices, users and portfolios). That database dump is not in this repository, so import it first.

1. **Configure the backend.**
   ```bash
   cd backend
   cp .env.example .env
   ```
   In `.env`, set `DB_PASSWORD` to your MySQL password. Set `FLASK_SECRET_KEY` to the output of `python -c "import secrets; print(secrets.token_hex(32))"`. Never commit `.env`.

2. **Install the Python packages.**
   ```bash
   pip install -r requirements.txt
   ```

3. **Run migration 004.** It adds the 11 tables for alerts, notifications and competitions. It only creates tables, never changes existing ones, and is safe to run twice. Take a backup first.
   ```bash
   mysqldump -u root -p course_project > backup.sql
   mysql -u root -p course_project < migrations/004_alerts_notifications_competitions.sql
   ```

4. **Start the services.** Use three terminals, each starting from the project root.
   ```bash
   cd backend && python update_quote.py --every 60
   ```
   ```bash
   cd backend && python app.py
   ```
   ```bash
   cd frontend && npm ci && npm run dev
   ```

5. **Get admin rights.** Open http://localhost:5173 and register an account. To let it create competitions, run:
   ```bash
   cd backend && python make_admin.py <username>
   ```
   Then sign out and back in.

**On a Mac,** port 5000 is used by AirPlay. Set `PORT=5050` in `backend/.env`. Then copy `frontend/.env.example` to `frontend/.env.local` and set `VITE_API_BASE_URL=http://127.0.0.1:5050` there.

### Settings

| File | Setting | Meaning |
|---|---|---|
| `backend/.env` | `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | MySQL connection |
| | `FLASK_SECRET_KEY` | Signs login tokens. If it's missing, a random key is used and everyone is signed out on restart. |
| | `PORT`, `FLASK_DEBUG` | API port (default 5000); debug off unless set to 1 |
| | `MAX_QUOTE_AGE_MINUTES` | Orders on older prices are refused (default 30) |
| `frontend/.env.local` (optional, copy of `.env.example`) | `VITE_API_MODE` | `live` (default, real backend) or `mock` (demo data) |
| | `VITE_API_BASE_URL` | Backend address |
| | `VITE_DISABLED_FEATURES` | Hide features, e.g. `alerts,arena,notifications` |

See [DEMO_DAY_CHECKLIST.md](DEMO_DAY_CHECKLIST.md) for the full step-by-step setup and troubleshooting.

## Database

There are 23 tables: the 12 original ones, plus 11 added by migration 004.

| Area | Tables |
|---|---|
| Market | `sectors`, `companies`, `stock_prices`, `current_quotes` |
| Users and trading | `users`, `portfolios`, `holdings`, `transactions`, `watchlist`, `user_roles` (new) |
| Alerts (new) | `alerts`, `alert_triggers`, `notifications` |
| Trading Arena (new) | `competitions`, `competition_participants`, `competition_portfolios`, `competition_holdings`, `competition_transactions`, `competition_purchase_lots`, `competition_lot_sale_allocations` |
| Other | `schema_migrations` (which migrations have run), `portfolio_snapshots` and `revoked_tokens` (prepared, not used yet) |

Times are stored in UTC. The full list of keys and constraints is in [`004_alerts_notifications_competitions.sql`](backend/migrations/004_alerts_notifications_competitions.sql).

## API

43 JSON routes. Signed-in routes take `Authorization: Bearer <token>` from `/api/auth/login`.

| Group | Routes |
|---|---|
| Auth | `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/logout` |
| Market | `GET /api/companies`, `/api/quotes`, `/api/stock-prices`, `/api/sectors`, `/api/company/<id>` |
| Portfolio | `GET /api/portfolio`, `/api/portfolio/transactions`, `/api/portfolio/lots`, `/api/portfolio/lots/<id>`; `POST /api/portfolio/trades/preview`, `/api/portfolio/trades` |
| Watchlist | `GET` and `POST /api/watchlist`, `DELETE /api/watchlist/<company_id>` |
| Alerts | `GET` and `POST /api/alerts`; `GET`, `PATCH` and `DELETE /api/alerts/<id>`; `POST /api/alerts/<id>/pause`, `/resume`, `/reactivate`; `POST /api/admin/alerts/evaluate` |
| Notifications | `GET /api/notifications`, `POST /api/notifications/<id>/read`, `POST /api/notifications/read-all` |
| Trading Arena | `GET` and `POST /api/competitions`; `POST /api/competitions/join-by-code`; `GET /api/competitions/<id>`; `POST .../join`, `.../invitation-code`; `GET .../leaderboard`, `.../portfolio`, `.../transactions`, `.../lots`, `.../lots/<lot_id>`; `POST .../trades`, `.../trades/preview` |

Errors come back as JSON: `{"error": {"code": "...", "message": "..."}}`.

## Testing

```bash
cd frontend && npm run check
```

This runs the type check, lint, unit tests and the production build.

What we checked on MySQL, using a copy of the database and made-up price movements:

| Check | Result |
|---|---|
| End-to-end API test on a fresh copy plus migration | 55 of 55 checks passed |
| Personal FIFO against an independent calculation (300 random orders) | 120 sales, 0 differences |
| Invalid writes to the new tables (overselling, broken totals and so on) | 14 of 14 rejected by MySQL |
| 8 simultaneous sales of the same shares, repeated 20 times | exactly 1 succeeded every time |
| 600 simulated alerts, with stale and repeated updates | all fired at the right moment, no duplicates |
| Rebuilding trade performance | about 12 ms for 1,000 transactions, 70 ms for 5,000 |
| Frontend unit tests | 18 of 18 passed |

## Project structure

```
backend/
  app.py                 auth, market data, portfolio, trading, FIFO lots, watchlist
  mp/                    alerts, notifications, Trading Arena (routes + logic)
  migrations/004_*.sql   the 11 new tables
  update_quote.py        price updater and alert check (--every 60)
  update_stock_prices.py daily price history for charts
  make_admin.py          gives an account the admin role
  db_config.py           reads settings from backend/.env
frontend/
  src/pages/             overview, portfolio, alerts, arena
  src/api/               typed API contract, HTTP client, demo-mode mock
  src/state/             session, market data, watchlist
  tests/                 unit tests (Vitest)
docs/screenshots/        images used in this README
DEMO_DAY_CHECKLIST.md    setup, demo order and troubleshooting
CHANGES_STEP2.md         log of the backend integration changes
```

## Team

| Member | Worked on |
|---|---|
| **Adi Vishal** | Price pipeline, market pages, watchlist, sign-in, frontend structure, integration |
| **Aarav Sharan** | Portfolio, buy and sell with row locks, FIFO lots, trade performance, FIFO and concurrency tests |
| **Aaron Dsouza** | Smart Alerts, crossing and de-duplication logic, notifications |
| **Aarnav Slesh** | Database design, migration 004 and constraints, admin roles, Trading Arena |

Project guide: Prof. Sanyukta Deshmukh, Vishwakarma Institute of Technology, Pune.
