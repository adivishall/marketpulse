# MarketPulse API contract (new features)

Every endpoint the new frontend calls. `backend-handoff/reference/` contains a working
Flask implementation of all of them (`mp/routes.py`), tested end to end.

## Conventions

- **Auth:** the frontend sends `Authorization: Bearer <token>` on every request once signed in
  (token from `POST /api/auth/login`, stored in `localStorage["mp_token"]`).
  Any endpoint below marked 🔒 returns `401` without a valid token.
  If your existing login uses Flask sessions/cookies instead, keep it: see *Plugging in your auth* in `README.md`.
- **Errors:** non-2xx responses return
  `{"error": {"code": "INSUFFICIENT_SHARES", "message": "You hold 3 share(s) of TCS but tried to sell 5."}}`.
  The UI shows `message` to the user as-is, so keep messages human-readable.
- **Numbers:** money and prices are JSON numbers (2 dp). Percentages are numbers like `8.33` (meaning 8.33%).
- **Times:** ISO-8601 UTC with `Z`, e.g. `"2026-11-13T05:30:00Z"`. The UI converts to the viewer's local time.
- **Ownership:** a user can only read or change their own portfolio, lots, alerts and notifications.
  Another user's IDs return `404` (not `403`) so IDs can't be probed.

## Auth (existing system or the reference one)

| Method | Path | Body | Returns |
|---|---|---|---|
| POST | `/api/auth/login` | `{username, password}` | `{token, user}` |
| POST | `/api/auth/register` | `{username, password}` | `{token, user}` (also creates a personal portfolio) |
| POST | `/api/auth/logout` 🔒 | – | `{ok: true}` |
| GET | `/api/auth/me` 🔒 | – | `user` |

`user` = `{user_id, username, roles: ["admin" | "competition_creator", ...]}`. Roles come from the new
`user_roles` table. Only users with a role can create competitions.

## Existing market endpoints (unchanged)

`GET /api/companies`, `/api/quotes`, `/api/sectors`, `/api/company/<id>`, `/api/stock-prices?company_id=&limit=`.
The new screens reuse `/api/companies` and `/api/quotes` (company search, latest price in order tickets and alert previews).
Optional, dev only: `GET /api/dev/info` → `{max_quote_age_minutes}`; if it's missing the UI assumes 30.

---

## Feature 1: Portfolio + FIFO purchase lots

Personal portfolio paths start with `/api/portfolio`. Competition portfolios use **the same shapes** under
`/api/competitions/<cid>/...` (see Feature 3), so the frontend uses one component for both.

### GET `/api/portfolio` 🔒 (competition: GET `/api/competitions/<cid>/portfolio`)
```json
{
  "cash_balance": 28912.95, "invested": 71602.31, "market_value": 73394.50, "total_value": 102307.45,
  "unrealized_pl": 1792.19, "realized_pl": 515.26, "valuation_has_stale_prices": false,
  "holdings": [{
    "company_id": 1, "company_name": "Tata Consultancy Services", "ticker": "TCS", "sector_name": "Information Technology",
    "quantity": 10, "average_buy_price": 3520.00, "invested": 35200.00, "market_value": 35043.60,
    "unrealized_pl": -156.40, "return_pct": -0.44, "weight_pct": 47.8,
    "latest_price": 3504.36, "price_time": "2026-11-13T13:34:27Z", "price_stale": false, "price_available": true
  }]
}
```
`average_buy_price` and `invested` are the cost of the **remaining FIFO lots** (not a running average of all buys).
Competition version adds `starting_capital, competition_status, return_pct, rank, participant_count`.

### POST `/api/portfolio/trades` 🔒 (competition: POST `/api/competitions/<cid>/trades`)
Body `{"company_id": 1, "side": "BUY" | "SELL", "quantity": 6}` → `201`
```json
{ "transaction_id": 12, "transaction_type": "SELL", "ticker": "TCS", "quantity": 6, "price_per_share": 3525.22,
  "total_amount": 21151.32, "cash_balance": 50064.27, "realized_pl": 51.32,
  "allocations": [
    {"lot_id": 1, "quantity": 5, "purchase_price": 3500.00, "sell_price": 3525.22, "cost_basis": 17500.00, "realized_pl": 126.10, "lot_status": "CLOSED", "remaining_quantity": 0},
    {"lot_id": 2, "quantity": 1, "purchase_price": 3600.00, "sell_price": 3525.22, "cost_basis": 3600.00, "realized_pl": -74.78, "lot_status": "PARTIALLY_SOLD", "remaining_quantity": 2}
  ] }
```
Executes at the latest stored quote. Errors: `400 INVALID_QUANTITY | INVALID_SIDE | INSUFFICIENT_FUNDS | INSUFFICIENT_SHARES`,
`404 NO_QUOTE`, `409 STALE_PRICE` (quote older than `max_quote_age_minutes`, default 30).
Competition-only: `403 NOT_A_PARTICIPANT`, `409 COMPETITION_NOT_ACTIVE`.

**Everything happens in one DB transaction:** lock the portfolio row (`SELECT … FOR UPDATE`), for sells lock the
open lots oldest-first, write the transaction, write lots/allocations, update cash, rebuild the holding row from the lots.

### GET `/api/portfolio/lots` 🔒 (competition: `/api/competitions/<cid>/lots`)
```json
{ "accounting_method": "FIFO",
  "summary": { "total_lots": 9, "open_trades": 7, "closed_trades": 2, "profitable_trades": 4, "loss_making_trades": 3,
    "best_trade": {"lot_id": 5, "ticker": "INFY", "company_name": "Infosys", "return_pct": 8.69, "unrealized_pl": 732.42},
    "worst_trade": {"lot_id": 2, "ticker": "TCS", "company_name": "…", "return_pct": -2.66, "unrealized_pl": -287.40},
    "total_realized_pl": 515.26, "total_unrealized_pl": 1792.19, "has_stale_prices": false },
  "lots": [{
    "lot_id": 2, "trade_id": 2, "buy_transaction_id": 2, "company_id": 1, "company_name": "…", "ticker": "TCS",
    "purchase_timestamp": "2026-11-06T05:30:00Z", "purchase_price": 3600.00,
    "original_quantity": 3, "remaining_quantity": 2, "sold_quantity": 1,
    "original_amount": 10800.00, "remaining_cost": 7200.00, "current_value": 7037.10,
    "unrealized_pl": -162.90, "return_pct": -2.26, "realized_pl": -74.78, "realized_return_pct": -2.08,
    "lot_status": "OPEN" | "PARTIALLY_SOLD" | "CLOSED", "source": "TRADE" | "BACKFILL_OPENING",
    "latest_price": 3518.55, "price_time": "…", "price_stale": false, "price_available": true }]
}
```
Formulas (per the brief): remaining cost = remaining qty × purchase price; current value = remaining qty × latest price;
unrealized P/L = current value − remaining cost; return % = unrealized P/L ÷ remaining cost × 100.
Closed lots have `current_value = 0`, `unrealized_pl = 0`, `return_pct = null`; their result is `realized_pl`.
Search, filters, date range and sorting are done in the browser on this list.

### GET `/api/portfolio/lots/<lot_id>` 🔒 (competition: `/api/competitions/<cid>/lots/<lot_id>`)
Same fields as one lot, plus
`"sale_allocations": [{"allocation_id", "sell_transaction_id", "sold_at", "quantity", "purchase_price", "sell_price", "cost_basis", "proceeds", "realized_pl"}]`.
`404 LOT_NOT_FOUND` if the lot isn't in the caller's portfolio.

### GET `/api/portfolio/transactions` 🔒 (competition: `/api/competitions/<cid>/transactions`)
`[{transaction_id, company_id, company_name, ticker, transaction_type, quantity, price_per_share, total_amount, transaction_time, realized_pl}]`
(`realized_pl` is null for buys), newest first.

---

## Feature 2: Smart Alerts + notifications

### Alert object
```json
{ "alert_id": 7, "company_id": 1, "ticker": "TCS", "company_name": "…",
  "alert_type": "PRICE_ABOVE" | "PRICE_BELOW" | "PCT_CHANGE" | "DAY_HIGH" | "DAY_LOW",
  "target_value": 3600.00, "reference_period": "PREV_CLOSE" | "SINCE_CREATED" | "SESSION" | null, "reference_price": null,
  "description": "Book profit", "alert_status": "ACTIVE" | "PAUSED" | "TRIGGERED" | "EXPIRED",
  "notification_preference": "IN_APP" | "IN_APP_AND_BROWSER",
  "created_at": "…", "updated_at": "…", "expires_at": null, "triggered_at": null,
  "condition_text": "TCS rises to or above ₹3,600.00",
  "current_price": 3547.98, "price_time": "…", "price_stale": false, "day_high": 3560.1, "day_low": 3510.0,
  "distance_pct": 1.47,                       // PRICE_* only
  "reference_value": 1385.00, "current_change_pct": 0.73   // PCT_CHANGE only
}
```
`target_value`: rupees for PRICE_*, signed percent for PCT_CHANGE (`3` = rise 3%, `-2.5` = fall 2.5%), null for DAY_*.

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/api/alerts` 🔒 | – | `{alerts: [...], counts: {ACTIVE, TRIGGERED, PAUSED, EXPIRED}, trigger_history: [{trigger_id, alert_id, alert_type, ticker, company_name, trigger_price, previous_price, quote_time, triggered_at}]}` |
| POST | `/api/alerts` 🔒 | `{company_id, alert_type, target_value?, reference_period?, description?, notification_preference?, expires_at?}` | `201` alert |
| GET | `/api/alerts/<id>` 🔒 | – | alert + `history` |
| PATCH | `/api/alerts/<id>` 🔒 | any create fields; or `{"alert_status": "ACTIVE"}` to re-arm a TRIGGERED/EXPIRED alert | alert |
| POST | `/api/alerts/<id>/pause` 🔒 | – | alert (only from ACTIVE) |
| POST | `/api/alerts/<id>/resume` 🔒 | – | alert (only from PAUSED; re-baselines so a crossing that happened while paused doesn't fire late) |
| DELETE | `/api/alerts/<id>` 🔒 | – | `204` |
| POST | `/api/admin/alerts/evaluate` 🔒 admin | – | evaluation stats (manual trigger; normally the updater calls the function directly) |

**Evaluation rules** (server side, `mp/alerts.py → evaluate_alerts`):
- Runs **after the market-data updater commits new quotes**. Quotes older than `max_quote_age_minutes` are skipped.
- A quote is evaluated once per alert (`last_quote_time`), so repeated refreshes never re-fire.
- PRICE_ABOVE fires when the previous evaluated price was **below** target and the new one is **at/above** (PRICE_BELOW mirrors).
  The first observation only sets the baseline; an alert created while already past its target waits for a real crossing.
- PCT_CHANGE: % change vs the reference (previous trading day's close, baseline 0% at session start; or the price when
  the alert was saved) crossing the threshold. One-shot.
- DAY_HIGH/DAY_LOW: fires when the quote's `day_high` rises (`day_low` falls) versus the previous evaluation in the same
  IST session, at most once per session; stays ACTIVE. Skipped if the feed has no day high/low.
- One-shot alerts become TRIGGERED. `alert_triggers(alert_id, dedupe_key)` is UNIQUE, so a trigger can't be recorded twice.

### Notifications
| Method | Path | Returns |
|---|---|---|
| GET | `/api/notifications?limit=30&unread=1&after_id=` 🔒 | `{notifications: [{notification_id, alert_id, title, message, notification_type, is_read, created_at, browser_push, trigger_price, quote_time}], unread_count}` |
| POST | `/api/notifications/<id>/read` 🔒 | `{ok: true}` |
| POST | `/api/notifications/read-all` 🔒 | `{ok: true, updated: n}` |

The UI polls `GET /api/notifications?limit=30` every 30 s. `browser_push: true` means the alert asked for a browser
pop-up; the browser only shows one if the user switched pop-ups on in the notification centre (permission is requested
only on that click). **No email is sent.**

---

## Feature 3: Trading Arena

### Competition object (list + detail)
```json
{ "competition_id": 2, "competition_name": "Campus Bull Run", "description": "…", "starting_balance": 100000.00,
  "start_date": "…", "end_date": "…", "max_participants": 50, "participant_count": 5,
  "competition_type": "PUBLIC" | "PRIVATE", "allow_late_join": false,
  "status": "UPCOMING" | "ACTIVE" | "COMPLETED" | "CANCELLED",
  "seconds_to_start": 0, "seconds_remaining": 851234, "progress_pct": 28.6,
  "is_joined": false, "is_creator": false, "can_join": false, "is_full": false,
  "my_rank": 1, "my_return_pct": 0.34 }          // list, joined competitions only
```
Detail adds `rules: [string]`, `scoring: {metric, formula, tiebreak}`, `creator`.
`status` is derived from dates on the server. Private competitions are invisible (`404`) to non-members.

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/api/competitions` 🔒 | – | `{competitions: [...], can_create: bool}` (public + ones you created/joined) |
| POST | `/api/competitions` 🔒 creator/admin | `{competition_name, description?, starting_balance, start_date, end_date, max_participants?, competition_type, invitation_code?, allow_late_join?}` | `201` competition (+ `invitation_code` **once**, for private) |
| GET | `/api/competitions/<cid>` 🔒 | – | detail |
| POST | `/api/competitions/<cid>/join` 🔒 | `{invitation_code?}` | `201` detail |
| POST | `/api/competitions/join-by-code` 🔒 | `{invitation_code}` | `201` detail |
| POST | `/api/competitions/<cid>/invitation-code` 🔒 creator/admin | – | `{competition_id, invitation_code}` (old code stops working) |
| GET | `/api/competitions/<cid>/leaderboard` 🔒 | – | see below |
| GET/POST | `/api/competitions/<cid>/portfolio`, `/trades`, `/transactions`, `/lots`, `/lots/<id>` 🔒 participant | – | same shapes as Feature 1 |

Join errors: `409 ALREADY_JOINED | COMPETITION_FULL | JOIN_DEADLINE_PASSED | COMPETITION_CLOSED`, `403 INVALID_INVITATION_CODE`.
Invitation codes are stored only as `HMAC-SHA256(MP_SECRET_KEY, CODE)`.

### Leaderboard
```json
{ "competition_id": 2, "status": "ACTIVE", "final": false, "valuation_basis": "LATEST_QUOTE" | "END_OF_COMPETITION",
  "computed_at": "…", "price_as_of": "…",
  "rows": [{ "rank": 1, "user_id": 6, "username": "kabir", "participant_status": "ACTIVE", "joined_at": "…",
    "starting_capital": 100000.00, "cash_balance": 34410.00, "holdings_value": 67377.80, "portfolio_value": 101787.80,
    "profit_loss": 1787.80, "return_pct": 1.79, "trade_count": 2, "stale_tickers": [], "unpriced_tickers": [] }] }
```
Computed entirely on the server: portfolio value = cash + Σ(quantity × one shared price per company).
Return % = (value − starting capital) ÷ starting capital × 100; ranked by return % descending, ties share a rank.
Stale prices are flagged (`stale_tickers`); a holding with no price at all is valued at cost and flagged (`unpriced_tickers`).
After the end date, holdings are valued at the last stored price at or before `end_date` (`final: true`).
