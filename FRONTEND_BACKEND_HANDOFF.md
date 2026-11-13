# MarketPulse: frontend ↔ backend API contract

This is everything the frontend calls. It was derived from the frontend code: every route below is called from
exactly one place, [`frontend/src/api/http.ts`](frontend/src/api/http.ts), and every type is defined in
[`frontend/src/types/models.ts`](frontend/src/types/models.ts).

> **Status of these endpoints.** Except for the five market-data routes marked **EXISTING (original frontend)**,
> every endpoint here is a **PROPOSAL**. None of them is claimed to exist on the backend. They describe what the
> frontend sends and expects. Routes, field names and error codes can change: if you implement something
> differently, update `src/api/http.ts` (URLs) and `src/types/models.ts` (shapes) and the UI keeps working.

## Mock mode is not a backend

The frontend can run two ways, chosen by `VITE_API_MODE` in `frontend/.env.local` (or the `--mode` flag):

| | Mock mode (`npm run dev:mock`) | Live mode (`npm run dev`, `npm run build`) |
|---|---|---|
| Adapter | `frontend/src/api/mock/mockApi.ts` | `frontend/src/api/http.ts` |
| Data | Synthetic demo data stored in the browser's `localStorage` | Your backend at `VITE_API_BASE_URL` |
| Network calls | **None**. Nothing is sent anywhere | All calls listed below |
| UI marker | Orange **DEMO MODE** badge in the header | No badge |
| In production builds | **Excluded** (tree-shaken out) | Included |

Everything that "works" in mock mode (buying, FIFO, alerts triggering, notifications, competitions, leaderboards)
is the mock adapter **imitating** this contract so the UI could be built and demonstrated. **None of it exists on a
server.** Each item below is backend work. The mock is still a useful executable reference for expected behaviour
(see `frontend/tests/mockApi.test.ts`), but don't deploy it or copy its in-memory storage.

**To switch to your backend:** in `frontend/`, run `cp .env.example .env.local`, set `VITE_API_MODE=live`,
`VITE_API_BASE_URL=http://<host>:<port>` and `VITE_AUTH_STRATEGY=bearer|cookie`, then `npm run dev`. No UI code changes.

## Calculations the backend owns (authoritative)

The frontend displays these values and never sends them back as facts:
execution price · trade totals · cash balances · holdings and average cost · purchase lots · FIFO allocation of sells ·
realized and unrealized P/L · return % · stale-price decisions · alert evaluation and triggering · notifications ·
competition status, join eligibility, portfolio valuation and rankings.
The only thing the browser calculates is the **order preview estimate**, and only when the preview endpoint (§6) is
missing. It is labelled as an estimate.

## Endpoint index (38 routes)

| # | Method | Route | Auth | Status | § |
|---|---|---|---|---|---|
| 1 | POST | `/api/auth/login` | – | Proposed (adapt existing auth) | 1 |
| 2 | POST | `/api/auth/register` | – | Proposed, optional | 1 |
| 3 | POST | `/api/auth/logout` | 🔒 | Proposed | 1 |
| 4 | GET | `/api/auth/me` | 🔒 | Proposed | 1 |
| 5 | GET | `/api/companies` | – | **Existing** (original frontend) | 2 |
| 6 | GET | `/api/quotes` | – | **Existing** | 2 |
| 7 | GET | `/api/sectors` | – | **Existing** | 2 |
| 8 | GET | `/api/company/<company_id>` | – | **Existing** | 2 |
| 9 | GET | `/api/stock-prices?company_id=&limit=` | – | **Existing** | 2 |
| 10 | GET | `/api/portfolio` | 🔒 | Proposed | 3 |
| 11 | POST | `/api/portfolio/trades` | 🔒 | Proposed | 4 |
| 12 | GET | `/api/portfolio/transactions` | 🔒 | Proposed | 4 |
| 13 | GET | `/api/portfolio/lots` | 🔒 | Proposed | 5 |
| 14 | GET | `/api/portfolio/lots/<lot_id>` | 🔒 | Proposed | 5 |
| 15 | POST | `/api/portfolio/trades/preview` | 🔒 | Proposed, optional (browser fallback) | 6 |
| 16 | GET | `/api/alerts` | 🔒 | Proposed | 7 |
| 17 | POST | `/api/alerts` | 🔒 | Proposed | 7 |
| 18 | PATCH | `/api/alerts/<id>` | 🔒 | Proposed | 7 |
| 19 | POST | `/api/alerts/<id>/pause` | 🔒 | Proposed | 7 |
| 20 | POST | `/api/alerts/<id>/resume` | 🔒 | Proposed | 7 |
| 21 | POST | `/api/alerts/<id>/reactivate` | 🔒 | Proposed | 7 |
| 22 | DELETE | `/api/alerts/<id>` | 🔒 | Proposed | 7 |
| 23 | GET | `/api/notifications?limit=30` | 🔒 | Proposed | 8 |
| 24 | POST | `/api/notifications/<id>/read` | 🔒 | Proposed | 8 |
| 25 | POST | `/api/notifications/read-all` | 🔒 | Proposed | 8 |
| 26 | GET | `/api/competitions` | 🔒 | Proposed | 9 |
| 27 | POST | `/api/competitions` | 🔒 admin/creator | Proposed | 9 |
| 28 | GET | `/api/competitions/<id>` | 🔒 | Proposed | 9 |
| 29 | POST | `/api/competitions/<id>/join` | 🔒 | Proposed | 9 |
| 30 | POST | `/api/competitions/join-by-code` | 🔒 | Proposed | 9 |
| 31 | POST | `/api/competitions/<id>/invitation-code` | 🔒 creator/admin | Proposed | 9 |
| 32 | GET | `/api/competitions/<id>/portfolio` | 🔒 participant | Proposed | 10 |
| 33 | POST | `/api/competitions/<id>/trades` | 🔒 participant | Proposed | 10 |
| 34 | POST | `/api/competitions/<id>/trades/preview` | 🔒 participant | Proposed, optional | 10 |
| 35 | GET | `/api/competitions/<id>/transactions` | 🔒 participant | Proposed | 10 |
| 36 | GET | `/api/competitions/<id>/lots` | 🔒 participant | Proposed | 10 |
| 37 | GET | `/api/competitions/<id>/lots/<lot_id>` | 🔒 participant | Proposed | 10 |
| 38 | GET | `/api/competitions/<id>/leaderboard` | 🔒 | Proposed | 11 |

"Existing" means the **original MarketPulse frontend already called it**. Please confirm the shapes match §2.

---

## 0. Conventions

| Topic | Contract |
|---|---|
| Base URL | `VITE_API_BASE_URL` (default `http://127.0.0.1:5000`). All paths start with `/api/`. |
| Format | JSON request and response bodies, `Content-Type: application/json`. `204 No Content` is accepted for deletes. |
| Auth | `VITE_AUTH_STRATEGY=bearer` (default): send `Authorization: Bearer <token>` (token from login). `cookie`: the frontend sends `credentials: "include"` and relies on your session cookie. |
| Unauthenticated | Any 🔒 endpoint returns **401** without a valid session. The frontend then signs the user out locally. |
| Ownership | Users only see their own portfolios, lots, alerts and notifications. **Return 404 (not 403) for another user's IDs.** |
| Errors | Non-2xx responses must look like `{"error": {"code": "INSUFFICIENT_SHARES", "message": "You hold 3 share(s) of TCS but tried to sell 5."}}`. The UI shows `message` to the user verbatim, so write it for humans. `code` is for logic. |
| Numbers | Money and prices are JSON numbers in rupees (2 dp). Percentages are plain numbers (`8.33` means 8.33%). Quantities are integers. |
| Time | ISO-8601 in UTC with `Z`, e.g. `"2026-11-13T05:30:00Z"`. The UI converts to local time. |
| Authority | The backend is the source of truth for prices, executed trades, FIFO allocation, P/L, alert evaluation and rankings. The frontend never sends computed financial values. |
| CORS | If the frontend is served from another origin (Vite dev server: `http://localhost:5173`), allow that origin, the `Authorization` and `Content-Type` headers, and `GET, POST, PATCH, DELETE`. With cookie auth, also `Access-Control-Allow-Credentials: true`. |

**Shared error codes** the UI understands (others work too; it shows the message): `AUTH_REQUIRED` 401,
`FORBIDDEN` 403, `NOT_FOUND` / `*_NOT_FOUND` 404, `VALIDATION_ERROR` / `INVALID_*` 400, `STALE_PRICE` 409.

---

## 1. Authentication

| | |
|---|---|
| Interfaces | `User { user_id: number; username: string; roles: ("admin" \| "competition_creator")[] }`, `AuthSession { token?: string; user: User }` |

### POST `/api/auth/login`
- **Purpose:** sign in. **Auth:** none. **Status:** PROPOSED (adapt to your existing auth).
- **Request (required):** `{ "username": string, "password": string }`
- **200:** `AuthSession`, i.e. `{ "token": "…", "user": { "user_id": 2, "username": "demo", "roles": [] } }` (omit `token` with cookie auth and set the cookie).
- **Errors:** `401 INVALID_CREDENTIALS`, `400 VALIDATION_ERROR`.

### POST `/api/auth/register`
- **Purpose:** create an account **and its personal portfolio** (starting virtual cash is your decision). **Auth:** none. **Status:** PROPOSED, optional (the "Create an account" link can be hidden if you don't support it).
- **Request:** `{ "username": string (3–30, letters/digits/_), "password": string (≥ 8) }`
- **201:** `AuthSession`. **Errors:** `400 INVALID_USERNAME | WEAK_PASSWORD`, `409 USERNAME_TAKEN`.

### POST `/api/auth/logout` 🔒
- **200/204.** Invalidate the token or session. The frontend clears its stored token either way.

### GET `/api/auth/me` 🔒
- **Purpose:** restore the session on page load. **200:** `User`. **401** when not signed in (normal for guests).
- `roles` controls admin-only UI: **the "Create competition" button only appears for `admin` / `competition_creator`**, and the server must enforce this too.

---

## 2. Stock search and market prices

Interfaces: `Company`, `Quote` (= `Stock`), `Sector`, `PriceBar` (see `models.ts`). Company search in the order
ticket and alert form filters `GET /api/companies` + `GET /api/quotes` in the browser, so no search endpoint is needed.

| Method | Route | Status | Purpose | Response |
|---|---|---|---|---|
| GET | `/api/companies` | **EXISTING (original frontend)** | Company list | `Company[]`: `{company_id, company_name, ticker, sector_name, exchange}` |
| GET | `/api/quotes` | **EXISTING** | Latest stored quote per company | `Quote[]`: Company fields + `{current_price, open_price, day_high, day_low, volume, last_updated}` |
| GET | `/api/sectors` | **EXISTING** | Sector list | `Sector[]`: `{sector_id?, sector_name, company_count}` |
| GET | `/api/company/<company_id>` | **EXISTING** | One company + quote | `Quote` (a one-element array is also accepted) |
| GET | `/api/stock-prices?company_id=&limit=` | **EXISTING** | Daily history, newest first | `PriceBar[]`: `{trade_date, open_price, high_price, low_price, close_price, volume}` |

- Auth: none (public market data), as in the original frontend.
- `last_updated` drives "stale price" warnings. Please return it as UTC ISO.
- `open_price` must be the **current session's open**. The ticker tape, market-watch "Change vs open" column, market
  breadth and top gainer/loser cards are all computed in the browser as `(current_price − open_price) ÷ open_price`
  and labelled "vs open". If `open_price` is null the UI shows "—".
- The status page counts history rows with `GET /api/stock-prices?limit=100000` (original behaviour). A cheaper
  `GET /api/stock-prices/count → {"count": n}` would be welcome; tell me and I'll switch `historyRecordCount()`.
- `day_high` / `day_low` may be `null`. The UI then says day-high/low alerts can't be evaluated. **Don't fabricate them.**

---

## 3. Personal portfolio  🔒

One account per user. **Competition portfolios use the same shapes under different routes (§10).**

### GET `/api/portfolio`
- **Purpose:** cash, holdings and valuation for My Portfolio. **Status:** PROPOSED.
- **200:** `Portfolio`
```json
{
  "cash_balance": 47411.07, "invested": 52691.67, "market_value": 52917.05, "total_value": 100328.12,
  "unrealized_pl": 225.38, "realized_pl": 102.74, "valuation_has_stale_prices": false,
  "holdings": [{
    "company_id": 1, "company_name": "Tata Consultancy Services", "ticker": "TCS", "sector_name": "Information Technology",
    "quantity": 4, "average_buy_price": 3525.00, "invested": 14100.00, "market_value": 14497.60,
    "unrealized_pl": 397.60, "return_pct": 2.82, "weight_pct": 27.4,
    "latest_price": 3624.40, "price_time": "2026-11-13T14:26:00Z", "price_stale": false, "price_available": true
  }]
}
```
- `average_buy_price` and `invested` should be the cost of the **remaining FIFO lots** (consistent with §5).
- `price_stale`: quote older than your freshness rule. `price_available: false` (with `latest_price: null`) when no price exists.
- **Errors:** `401`, `404 NO_PORTFOLIO`.

---

## 4. Buy/sell transactions  🔒

### POST `/api/portfolio/trades`
- **Purpose:** execute a virtual market order at the latest stored price. **Status:** PROPOSED.
- **Request (all required):** `TradeRequest = { "company_id": number, "side": "BUY" | "SELL", "quantity": integer ≥ 1 }`
- **201:** `TradeResult`
```json
{ "transaction_id": 28, "transaction_type": "SELL", "company_id": 1, "ticker": "TCS", "quantity": 6,
  "price_per_share": 3524.65, "total_amount": 21147.90, "transaction_time": "2026-11-13T14:22:41Z",
  "cash_balance": 47411.07, "realized_pl": 47.90,
  "allocations": [
    {"lot_id": 1, "purchase_timestamp": "2026-11-04T05:30:00Z", "quantity": 5, "purchase_price": 3500.00, "sell_price": 3524.65, "cost_basis": 17500.00, "realized_pl": 123.25, "remaining_quantity": 0, "lot_status": "CLOSED"},
    {"lot_id": 2, "purchase_timestamp": "2026-11-06T05:30:00Z", "quantity": 1, "purchase_price": 3600.00, "sell_price": 3524.65, "cost_basis": 3600.00, "realized_pl": -75.35, "remaining_quantity": 2, "lot_status": "PARTIALLY_SOLD"}
  ] }
```
  `realized_pl` is `null` and `allocations` is `[]` for buys.
- **Errors** (the UI shows `message`):
  `400 INVALID_QUANTITY | INVALID_SIDE | INSUFFICIENT_FUNDS | INSUFFICIENT_SHARES`, `404 UNKNOWN_COMPANY | NO_QUOTE`,
  `409 STALE_PRICE` (latest quote too old to trade on).
- **Backend responsibilities:** do it all in one DB transaction with row locks on the account (and lots for sells):
  check cash/shares → write the transaction → create a lot (buy) or consume lots oldest-first (sell) → update cash and holdings.

### GET `/api/portfolio/transactions`
- **200:** `Trade[]`, newest first: `{transaction_id, company_id, company_name, ticker, transaction_type, quantity, price_per_share, total_amount, transaction_time, realized_pl}` (`realized_pl` null for buys).

---

## 5. Individual trade performance (purchase lots)  🔒

Each BUY is a **purchase lot**. Sells consume lots **FIFO** (oldest `purchase_timestamp` first, then lowest `lot_id`).

### GET `/api/portfolio/lots`
- **Purpose:** the Individual Trade Performance table and summary cards. **Status:** PROPOSED.
- **200:** `LotsResponse`
```json
{ "accounting_method": "FIFO",
  "summary": { "total_lots": 9, "open_trades": 6, "closed_trades": 3, "profitable_trades": 4, "loss_making_trades": 2,
    "best_trade":  {"lot_id": 3, "ticker": "TCS", "company_name": "…", "return_pct": 5.47, "unrealized_pl": 348.40},
    "worst_trade": {"lot_id": 8, "ticker": "ITC", "company_name": "…", "return_pct": -2.49, "unrealized_pl": -434.40},
    "total_realized_pl": 102.74, "total_unrealized_pl": 225.38, "has_stale_prices": false },
  "lots": [ PurchaseLot, … ] }
```
`PurchaseLot`:
```json
{ "lot_id": 2, "trade_id": 2, "buy_transaction_id": 2, "company_id": 1, "company_name": "…", "ticker": "TCS",
  "purchase_timestamp": "2026-11-06T05:30:00Z", "purchase_price": 3600.00,
  "original_quantity": 3, "remaining_quantity": 2, "sold_quantity": 1,
  "original_amount": 10800.00, "remaining_cost": 7200.00, "current_value": 7265.66,
  "unrealized_pl": 65.66, "return_pct": 0.91, "realized_pl": -75.35, "realized_return_pct": -2.09,
  "lot_status": "OPEN" | "PARTIALLY_SOLD" | "CLOSED",
  "latest_price": 3632.83, "price_time": "…", "price_stale": false, "price_available": true }
```
- **Formulas:** remaining cost = remaining qty × purchase price; current value = remaining qty × latest price;
  unrealized P/L = current value − remaining cost; return % = unrealized P/L ÷ remaining cost × 100.
  Closed lots: `current_value = 0`, `unrealized_pl = 0`, `return_pct = null`, and their result is `realized_pl`.
  `best_trade`/`worst_trade` are among **open** lots by `return_pct`.
- Search, profit/loss filter, status filter, date range and sorting all happen in the browser on this list, so no query
  parameters are needed. (If lists get large, add `?status=&from=&to=&page=` later; the UI change is small.)

### GET `/api/portfolio/lots/<lot_id>`
- **Purpose:** expanded trade detail with the sales that consumed it. **200:** `LotDetail` = `PurchaseLot` +
  `"sale_allocations": [{ "allocation_id", "sell_transaction_id", "lot_id", "sold_at", "quantity", "purchase_price", "sell_price", "cost_basis", "proceeds", "realized_pl" }]` (oldest first).
- **Errors:** `404 LOT_NOT_FOUND` (including someone else's lot).

---

## 6. FIFO sale allocation preview  🔒 (optional but recommended)

### POST `/api/portfolio/trades/preview`
- **Purpose:** the order ticket's live estimate, and which lots a sell would consume. **Status:** PROPOSED.
- **Request:** `TradeRequest` (same as §4). **Side effects: none.**
- **200:** `TradePreview`
```json
{ "side": "SELL", "company_id": 1, "ticker": "TCS", "quantity": 6, "price_per_share": 3524.65, "estimated_total": 21147.90,
  "quote_time": "2026-11-13T14:22:00Z", "quote_stale": false, "cash_available": 26263.17, "shares_held": 10,
  "allocations": [ AllocationLine, … ], "estimated_realized_pl": 47.90,
  "warnings": [] }
```
  `warnings`: human-readable reasons the order would fail (`"You hold 10 share(s) of TCS."`). An empty array means valid.
  The UI disables "Review order" while there are warnings. Validation errors should go in `warnings` with `200`,
  not as 4xx.
- **If this endpoint doesn't exist yet** (404/405/501), the frontend computes the same preview **in the browser**
  from §3 + §5 + quotes and labels it "Estimate calculated in your browser; the server decides the final result."
  So it's not blocking, but the server version is authoritative.

---

## 7. Smart Alerts  🔒

`Alert`, `AlertInput`, `AlertsResponse`, `AlertTrigger` in `models.ts`.

| Method | Route | Purpose | Request | Response |
|---|---|---|---|---|
| GET | `/api/alerts` | Dashboard: all my alerts, counts, trigger history | – | `AlertsResponse` |
| POST | `/api/alerts` | Create | `AlertInput` | `201 Alert` |
| PATCH | `/api/alerts/<id>` | Edit (ACTIVE or PAUSED only) | partial `AlertInput` | `Alert` |
| POST | `/api/alerts/<id>/pause` | ACTIVE → PAUSED | – | `Alert` |
| POST | `/api/alerts/<id>/resume` | PAUSED → ACTIVE (re-baseline, see below) | – | `Alert` |
| POST | `/api/alerts/<id>/reactivate` | TRIGGERED/EXPIRED → ACTIVE | – | `Alert` |
| DELETE | `/api/alerts/<id>` | Delete | – | `204` |

All are PROPOSED.

**`AlertInput`** (create needs `company_id` and `alert_type`, plus `target_value` except for DAY_*):
```json
{ "company_id": 1, "alert_type": "PRICE_ABOVE" | "PRICE_BELOW" | "PCT_CHANGE" | "DAY_HIGH" | "DAY_LOW",
  "target_value": 3600,                // ₹ for PRICE_*; signed % for PCT_CHANGE (3 = rise 3%, -2.5 = fall 2.5%); null for DAY_*
  "reference_period": "PREV_CLOSE",    // PCT_CHANGE only: "PREV_CLOSE" | "SINCE_CREATED"
  "description": "Book profit",        // optional, ≤ 200 chars
  "notification_preference": "IN_APP", // or "IN_APP_AND_BROWSER"
  "expires_at": null }                 // optional ISO time
```
**`Alert`** (response): input fields plus
`alert_id, ticker, company_name, alert_status ("ACTIVE"|"PAUSED"|"TRIGGERED"|"EXPIRED"), created_at, updated_at, triggered_at, reference_price,`
`condition_text` (human sentence such as `"TCS rises to or above ₹3,600.00"`; the UI prints "Alert me when " + this),
`current_price, price_time, price_stale, day_high, day_low`, and optionally
`distance_pct` (PRICE_*), `reference_value` + `current_change_pct` (PCT_CHANGE) for the progress gauges.

**`AlertsResponse`:** `{ "alerts": Alert[], "counts": {"ACTIVE": n, "PAUSED": n, "TRIGGERED": n, "EXPIRED": n}, "trigger_history": [{trigger_id, alert_id, alert_type, ticker, company_name, trigger_price, previous_price, quote_time, triggered_at}] }`

**Errors:** `400 INVALID_ALERT_TYPE | UNKNOWN_COMPANY | INVALID_TARGET_VALUE | INVALID_REFERENCE_PERIOD | TOO_MANY_ALERTS`,
`404 ALERT_NOT_FOUND`, `409 ALERT_NOT_EDITABLE | INVALID_STATUS_CHANGE`.

**Evaluation semantics the UI describes to users** (the backend must evaluate after each market-data update):
- Never evaluate on stale quotes, and evaluate each quote once per alert (track the last quote time).
- PRICE_ABOVE fires once when the previous evaluated price was **below** the target and the new price is **at or above**
  it. PRICE_BELOW mirrors this. Creating an alert while already past the target must **not** fire until a real crossing.
- PCT_CHANGE: % change versus the reference (previous trading day's close, which resets daily, or the price when saved)
  crossing the threshold. One-shot.
- DAY_HIGH/DAY_LOW: fires when the quote's day high rises (or day low falls) versus the previous evaluation in the same
  trading session, at most once per session, and stays ACTIVE. Skipped when the feed has no day high/low.
- One-shot alerts become TRIGGERED. Never create two notifications for the same trigger.
- Resume and reactivate re-baseline from the current price, so a crossing during a pause doesn't fire late.

---

## 8. Notifications  🔒

| Method | Route | Purpose | Response |
|---|---|---|---|
| GET | `/api/notifications?limit=30` (`&unread=1` optional) | Bell dropdown + badge (polled every `VITE_NOTIFICATION_POLL_MS`, default 30 s) | `NotificationsResponse` |
| POST | `/api/notifications/<id>/read` | Mark one read | `200 {}` or `204` |
| POST | `/api/notifications/read-all` | Mark all read | `200 {}` or `204` |

All are PROPOSED.

`NotificationsResponse = { "notifications": AppNotification[] (newest first), "unread_count": number }`
`AppNotification = { notification_id, alert_id|null, title, message, notification_type: "ALERT"|"COMPETITION"|"SYSTEM", is_read, created_at, browser_push, trigger_price?, quote_time? }`

- `browser_push: true` means the alert asked for a browser pop-up. The frontend shows one only if the user switched
  pop-ups on in the bell menu, and it requests permission only on that click. **No email is expected.**
- The frontend detects new notifications by `notification_id` increasing, so IDs must be monotonic per user.
- **Errors:** `404 NOTIFICATION_NOT_FOUND`.

---

## 9. Trading Arena  🔒

`Competition`, `CompetitionDetail`, `CompetitionList`, `CompetitionInput`, `CompetitionMembership` in `models.ts`.
All routes are PROPOSED.

### GET `/api/competitions`
- **200:** `CompetitionList = { "competitions": Competition[], "can_create": boolean }`. Include public competitions
  plus private ones the user created or joined. **Never list other private competitions.**
- `Competition`:
```json
{ "competition_id": 2, "competition_name": "Campus Bull Run", "description": "…", "starting_balance": 100000,
  "start_date": "…Z", "end_date": "…Z", "max_participants": 50, "participant_count": 4,
  "competition_type": "PUBLIC" | "PRIVATE", "allow_late_join": false,
  "status": "UPCOMING" | "ACTIVE" | "COMPLETED" | "CANCELLED",
  "seconds_to_start": 0, "seconds_remaining": 851234, "progress_pct": 28.6,
  "is_joined": false, "is_creator": false, "can_join": false, "is_full": false,
  "my_rank": 1, "my_return_pct": 0.34 }       // my_* only when is_joined
```
  `status`, `can_join`, `is_full` and the timing fields are server-computed so every client agrees.

### GET `/api/competitions/<id>`
- **200:** `CompetitionDetail` = `Competition` + `"rules": string[]`, `"scoring": {"metric", "formula", "tiebreak"}`, `"creator": "admin"`.
- **404 COMPETITION_NOT_FOUND** for private competitions the user may not see.

### POST `/api/competitions` (admin / competition_creator only)
- **Request:** `CompetitionInput`. Required: `competition_name` (3–80), `starting_balance` (₹1,000–₹1,00,00,000),
  `start_date`, `end_date` (ISO, end > start, start not in the past), `competition_type`. Optional: `description` (≤ 1000),
  `max_participants` (2–10,000 or null), `invitation_code` (6–20 alphanumeric; generate one if blank), `allow_late_join`.
- **201:** `CompetitionDetail` + `"invitation_code"` **once**, for private competitions (store only a hash).
- **Errors:** `403 FORBIDDEN`, `400 INVALID_NAME | INVALID_STARTING_BALANCE | INVALID_DATES | INVALID_MAX_PARTICIPANTS | INVALID_INVITATION_CODE`, `409 CODE_IN_USE`.

### POST `/api/competitions/<id>/join`
- **Request:** `{}` or `{ "invitation_code": "FINCLUB26" }` (private). **201:** `CompetitionDetail` (now `is_joined: true`).
- Creates the membership **and a new competition portfolio funded with `starting_balance`**. No money moves from the personal portfolio.
- **Errors:** `403 INVALID_INVITATION_CODE`, `409 ALREADY_JOINED | COMPETITION_FULL | JOIN_DEADLINE_PASSED | COMPETITION_CLOSED`, `404`.

### POST `/api/competitions/join-by-code`
- **Request:** `{ "invitation_code": string }` (match case-insensitively). **201:** `CompetitionDetail`. **Errors:** `404 INVALID_INVITATION_CODE`, plus the join errors above.

### POST `/api/competitions/<id>/invitation-code` (creator/admin)
- **200:** `{ "competition_id": 5, "invitation_code": "FWBAQ6WH" }`. The old code stops working.

---

## 10. Competition portfolios  🔒 (participants only)

Identical shapes to §3–§6, scoped to the user's portfolio **in that competition**:

| Personal route | Competition route |
|---|---|
| GET `/api/portfolio` | GET `/api/competitions/<id>/portfolio` → `CompetitionPortfolio` |
| POST `/api/portfolio/trades` | POST `/api/competitions/<id>/trades` |
| POST `/api/portfolio/trades/preview` | POST `/api/competitions/<id>/trades/preview` |
| GET `/api/portfolio/transactions` | GET `/api/competitions/<id>/transactions` |
| GET `/api/portfolio/lots` | GET `/api/competitions/<id>/lots` |
| GET `/api/portfolio/lots/<lot_id>` | GET `/api/competitions/<id>/lots/<lot_id>` |

- `CompetitionPortfolio` = `Portfolio` + `{ "starting_capital", "competition_status", "return_pct", "rank", "participant_count" }`.
- Extra errors: `403 NOT_A_PARTICIPANT` (public competition, not joined), `404` (private, not visible),
  `409 COMPETITION_NOT_ACTIVE` for trades before the start or after the end.
- **Must never read or write the personal portfolio.** The UI labels these screens "Competition account" for that reason.

---

## 11. Leaderboards  🔒

### GET `/api/competitions/<id>/leaderboard`
- **Purpose:** podium + ranking table (re-fetched every 60 s while open). Visible to anyone who can see the competition.
- **200:** `Leaderboard`
```json
{ "competition_id": 2, "status": "ACTIVE", "final": false, "valuation_basis": "LATEST_QUOTE" | "END_OF_COMPETITION",
  "computed_at": "…Z", "price_as_of": "…Z",
  "rows": [{ "rank": 1, "user_id": 3, "username": "asha", "competition_id": 2, "joined_at": "…Z",
    "participant_status": "ACTIVE", "starting_capital": 100000, "cash_balance": 35190.60, "holdings_value": 66806.80,
    "portfolio_value": 101997.40, "profit_loss": 1997.40, "return_pct": 2.00, "trade_count": 2,
    "stale_tickers": [], "unpriced_tickers": [] }] }
```
- **Rules:** portfolio value = cash + Σ(quantity × one shared price per stock); return % = (value − starting capital)
  ÷ starting capital × 100; sort by return % descending; equal returns share a rank. Rows are pre-sorted, so the UI does not re-rank.
  Flag stale prices (`stale_tickers`) and holdings with no price (`unpriced_tickers`). Once `final: true`, value at
  the end of the competition.
- The UI highlights the row whose `user_id` equals `/api/auth/me`'s `user_id`.

---

## 12. Integration checklist for the backend

1. Implement §1 (or map your existing auth to it) so `GET /api/auth/me` returns `roles`.
2. Implement §3–§5 for the personal account. Route your **existing buy/sell code** through lot creation and FIFO consumption.
3. (Optional) §6 preview. Without it, the browser estimate is used.
4. §7–§8 and hook alert evaluation into the price updater.
5. §9–§11.
6. In `frontend/.env.local` set `VITE_API_MODE=live`, `VITE_API_BASE_URL=<your server>` and `VITE_AUTH_STRATEGY`, then `npm run dev`.
7. Anything you name differently: change the URL in `frontend/src/api/http.ts` or the field in `frontend/src/types/models.ts`.
   `npm run typecheck` then shows every UI line affected.
