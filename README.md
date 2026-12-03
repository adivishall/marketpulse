# MarketPulse

Virtual stock trading and analysis platform for NSE companies (DBMS course project).
Flask + MySQL backend, TypeScript/Vite frontend, Chart.js charts, prices from yfinance.

- **Run it / demo:** see [DEMO_DAY_CHECKLIST.md](DEMO_DAY_CHECKLIST.md).
- **What changed and why:** see [CHANGES_STEP2.md](CHANGES_STEP2.md).

| Folder | Contents |
|---|---|
| `backend/app.py` | Auth, market data, personal portfolio, BUY/SELL with FIFO, trade preview, transactions, purchase lots, watchlist |
| `backend/mp/` | Smart alerts, notifications, Trading Arena (competitions, leaderboard, competition portfolios) |
| `backend/migrations/` | `004_alerts_notifications_competitions.sql` (additive) |
| `backend/update_quote.py` | Latest prices from yfinance into `current_quotes`; checks alerts (`--every 60` to keep running) |
| `backend/update_stock_prices.py` | Daily history into `stock_prices` |
| `backend/make_admin.py` | Gives an account the admin role |
| `frontend/` | Web app (`npm run dev`; `npm run dev:mock` for demo data without a backend) |

Settings live in `backend/.env` (copy `backend/.env.example`); never share that file.
