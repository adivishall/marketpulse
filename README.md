# MarketPulse frontend

MarketPulse is an NSE stock-analysis and **virtual** trading web app: market overview, company and sector analysis,
price history, a personal paper-trading portfolio that tracks every purchase separately with FIFO accounting, smart
price alerts with notifications, and trading competitions between users. No real money or broker is involved.

This package is the complete **frontend**. The backend (Flask + MySQL, authentication, price updates, trading
logic) is built separately and connects through the API contract in
[FRONTEND_BACKEND_HANDOFF.md](FRONTEND_BACKEND_HANDOFF.md).

| Read | When |
|---|---|
| **README.md** (this file) | First |
| [FRONTEND_BACKEND_HANDOFF.md](FRONTEND_BACKEND_HANDOFF.md) | Before writing backend code: all 38 routes, payloads, errors, types, and what the backend must calculate |
| [FRONTEND_SETUP.md](FRONTEND_SETUP.md) | Configuration options, scripts, folder structure |
| [FRONTEND_FEATURES.md](FRONTEND_FEATURES.md) | Every screen and behaviour, and what is mocked vs. needs the backend |
| `frontend/.env.example` | Template for the frontend settings (API URL, mode, auth style) |

## What the frontend implements

| Area | Screens and behaviour |
|---|---|
| Market data | Ticker tape, market breadth and top movers, market-watch table with change vs open, company detail chart, sector analysis, historical trends, system status |
| My Portfolio → Individual Trade Performance | Every purchase as its own trade, with remaining shares, current value, realized/unrealized P/L, return %, status (Open / Partially sold / Closed), summary cards, filters, date range, sorting, and an expandable detail with the FIFO sale allocations |
| Buy / sell | Order ticket → live estimate with FIFO preview and validation → review & confirm → success/failure result |
| Smart Alerts | Price above/below, % move, new day high/low; live preview; edit, pause, resume, re-activate, delete; trigger history |
| Notifications | Header bell with unread badge, history, mark read / all read, opt-in browser pop-ups (no email) |
| Trading Arena | Competition discovery, join or join by invitation code, admin-only creation, separate competition portfolio, leaderboard with podium and your rank |

**Technology:** TypeScript (strict) · Vite 5 · Chart.js 4 · no UI framework · Vitest · ESLint.
Plain CSS with design tokens; Plus Jakarta Sans is bundled from npm (`@fontsource-variable/plus-jakarta-sans`). No images or CDN assets.

## Prerequisites

- Node.js **18 or newer** (tested on Node 22.23) and npm (tested on 10.9).
- For live mode: your backend running and reachable from the browser.

## Install

```bash
cd frontend
npm ci
```

## Run demo (mock) mode: no backend needed

```bash
cd frontend
npm run dev:mock
```
Open http://localhost:5173 and sign in as `demo` / `demo12345` (or `admin` / `admin12345` to create competitions).
The orange **DEMO MODE** badge opens demo controls (simulate price moves, trigger an alert, reset).

> **Mock mode is a stand-in.** All its data is synthetic and lives in the browser. Buying, FIFO, alerts,
> notifications and competitions only *imitate* the backend so the UI can be shown. None of that logic exists
> on a server yet.

## Connect your backend

```bash
cd frontend
cp .env.example .env.local
```
Edit `frontend/.env.local`:
```ini
VITE_API_MODE=live
VITE_API_BASE_URL=http://127.0.0.1:5000   # your Flask server, no trailing slash
VITE_AUTH_STRATEGY=bearer                 # "bearer" (Authorization header) or "cookie" (session cookie)
```
Then:
```bash
npm run dev
```
In your backend, allow CORS from `http://localhost:5173` (headers `Authorization`, `Content-Type`; methods
`GET, POST, PATCH, DELETE`; plus credentials if you use cookies).
The API base URL is only read in `frontend/src/config.ts`, and all routes live in `frontend/src/api/http.ts`.
UI components never build URLs.

## Production build

```bash
cd frontend
npm run build        # typecheck + build to frontend/dist (live mode; demo code excluded)
npm run preview      # optional: serve dist/ at http://localhost:4173
```
`VITE_*` values are baked in at build time, so set `.env.local` (or `.env.production`) before building.
`dist/` is plain static files; serve it from any web server or from Flask's static folder.

Quality checks: `npm run check` (typecheck + lint + tests + build).

## What needs backend implementation

Everything except the five existing market-data routes (`/api/companies`, `/api/quotes`, `/api/sectors`,
`/api/company/<id>`, `/api/stock-prices`):

1. **Auth** with `roles` (§1): login, logout, `me`, optionally register.
2. **Personal portfolio + trading + purchase lots (FIFO)** (§3–§5): portfolio, trades, transactions, lots, lot detail.
3. **Order preview** (§6, optional): without it the browser shows a labelled estimate.
4. **Smart Alerts** (§7) **and server-side alert evaluation** after each price update.
5. **Notifications** (§8).
6. **Trading Arena** (§9), **competition portfolios** (§10), **leaderboards** (§11).

## Suggested integration order

1. Run `npm run dev:mock` once to see the target behaviour.
2. Implement `/api/auth/me` + `/api/auth/login`, switch to live mode, and confirm you can sign in.
3. Implement §3–§5 and route your existing buy/sell logic through purchase lots. Check *My Portfolio*.
4. Implement §7–§8 and hook alert evaluation into the price updater. Check *Smart Alerts* and the bell.
5. Implement §9–§11. Check *Trading Arena*.
6. If you name a route or field differently, change it in `frontend/src/api/http.ts` or `frontend/src/types/models.ts`
   and run `npm run typecheck` to see every screen affected.
