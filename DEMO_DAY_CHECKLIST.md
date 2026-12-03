# MarketPulse: demo-day checklist (review on 3 December 2026, 11:00)

Do steps 1 to 4 once, as early as possible. Do steps 5 to 7 within 30 minutes of the review.
All commands run from the `MarketPulse` folder unless a step says otherwise.

## Once

1. **Create `backend/.env`** from the template and fill in your MySQL password:
   ```
   cd backend
   copy .env.example .env        (Windows)   |   cp .env.example .env   (Mac)
   ```
   In `.env`, set `DB_PASSWORD=` to your MySQL root password and `FLASK_SECRET_KEY=` to the output of
   `python -c "import secrets; print(secrets.token_hex(32))"`. Never share `.env` or put it in a ZIP.
   On a Mac, also set `PORT=5050` (AirPlay uses 5000) and change `VITE_API_BASE_URL` in
   `frontend/.env.local` to `http://127.0.0.1:5050`.

2. **Back up the database, then run migration 004** (adds 11 new tables for alerts, notifications and
   competitions; it does not change any existing table or row, and it is safe to run twice):
   ```
   mysqldump -u root -p course_project > course_project_before_004.sql
   mysql -u root -p course_project < backend/migrations/004_alerts_notifications_competitions.sql
   ```

3. **Register your accounts in the app** (step 7 starts it), then make one of them admin so it can create
   competitions: `cd backend` then `python make_admin.py <username>`. Sign out and in again.
   Register a second account too, so the leaderboard has two players.

4. **Install frontend packages** (only if `frontend/node_modules` is missing): `cd frontend` then `npm ci`.
   The backend needs no new Python packages.

## Before the review (in this order)

5. **Start MySQL** and check the connection: `cd backend` then `python testconnection.py`.

6. **Start the price updater and leave it running** in its own window:
   `cd backend` then `python update_quote.py --every 60`.
   It refreshes prices every minute, so orders are never refused as "stale price" (older than 30 minutes),
   and it checks price alerts after every update. (`python update_quote.py` without `--every` updates once.)
   *(Optional, once)* `python update_stock_prices.py` refreshes the chart history, which ends on 9 October.

7. **Start the backend** in a second window: `cd backend` then `python app.py`.
   **Start the frontend** in a third: `cd frontend` then `npm run dev`, and open http://localhost:5173.
   The status page (last icon in the left rail) should say "Backend: Reachable".

## What to show (about 12 minutes)

| Order | Screen | Point to make |
|---|---|---|
| 1 | Market overview, a company page, sectors | NSE prices from yfinance stored in MySQL |
| 2 | Register / sign in | Hashed passwords; signed tokens; roles from `user_roles` |
| 3 | ☆ on two stocks, then the ★ Watchlist filter | `watchlist` table, composite key (user, company) |
| 4 | Buy one stock twice, sell part of it (FIFO preview, then result) | Oldest shares are sold first |
| 5 | Individual Trade Performance; expand a trade | Per-purchase profit and the sale that used it |
| 6 | Smart Alerts: create a "price rises above" alert just above the current price | Fires only on a real crossing, once; stored in `alerts` / `alert_triggers` |
| 7 | The bell | One notification per trigger (unique key) |
| 8 | Trading Arena (as admin): create a competition, join it from the second account, trade, open the leaderboard | Separate competition portfolio and tables; personal portfolio untouched; ranks by return % |
| 9 | Transactions tab, status page | Full history; data freshness |

An alert only fires when the real NSE price crosses its target during the demo, so pick a target very close
to the current price, or show an alert that already fired earlier.

## If something goes wrong during the demo

- **"Stale price" on every order:** the updater window was closed; start step 6 again.
- **"Could not reach the server":** the backend window was closed or crashed; start it again (step 7).
- **Alerts / Arena show "This feature needs migration 004":** step 2 was skipped. Run it, or hide those pages
  by setting `VITE_DISABLED_FEATURES=alerts,arena,notifications` in `frontend/.env.local` and restarting `npm run dev`.
- **No "Create competition" button:** the account is not admin (step 3), or you didn't sign in again.
- **Signed out after restarting the backend:** `FLASK_SECRET_KEY` is missing from `.env`; sign in again.
- **Backup plan:** `cd frontend` then `npm run dev:mock` shows the whole interface with demo data and no backend.
  It is labelled DEMO MODE; say so if you use it.
