# Frontend setup

**Requirements:** Node.js 18+ (tested with Node 22) and npm. There's no other tooling and no backend needed for demo mode.

## 1. Install

From the folder you extracted (the one that contains this file):

```bash
cd frontend
npm ci          # installs the exact versions in package-lock.json (use `npm install` if you change dependencies)
```

## 2. Run in demo (mock) mode: no backend needed

```bash
npm run dev:mock
```
Open the URL Vite prints (normally http://localhost:5173). A **DEMO MODE** badge appears in the header.

- Sign in as **`demo` / `demo12345`** (regular user with sample trades, alerts and competitions) or
  **`admin` / `admin12345`** (can create competitions). The sign-in dialog lists both. Click a name to fill it in.
- Click the **DEMO MODE** badge for demo controls: *Simulate a market update*, *Trigger one of my alerts*,
  *Set a price*, and *Reset demo data*.
- Demo data is synthetic and lives only in this browser (`localStorage`). Prices also drift on their own every 20 s.

## 3. Run against a real backend

```bash
cp .env.example .env.local
# edit .env.local:
#   VITE_API_MODE=live
#   VITE_API_BASE_URL=http://127.0.0.1:5000     # your Flask server
#   VITE_AUTH_STRATEGY=bearer                   # or cookie
npm run dev
```
The backend has to implement [`FRONTEND_BACKEND_HANDOFF.md`](FRONTEND_BACKEND_HANDOFF.md) and allow the dev
origin `http://localhost:5173` via CORS. If it isn't reachable, the app shows "API unreachable" and error messages.
It never falls back to demo data in live mode.

## 4. Configuration (`.env.example`)

| Variable | Default | Meaning |
|---|---|---|
| `VITE_API_MODE` | `live` | `mock` = in-browser demo adapter, `live` = real backend |
| `VITE_API_BASE_URL` | `http://127.0.0.1:5000` | Backend origin, no trailing slash |
| `VITE_AUTH_STRATEGY` | `bearer` | `bearer` (Authorization header) or `cookie` (`credentials: "include"`) |
| `VITE_NOTIFICATION_POLL_MS` | `30000` | Notification bell polling interval |
| `VITE_MAX_QUOTE_AGE_MINUTES` | `30` | When the UI marks a price as stale (display only; the backend decides) |

Every `VITE_` value ends up in the browser bundle, so never put secrets here.

## 5. Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Dev server, live mode (uses `.env.local`) |
| `npm run dev:mock` | Dev server, demo mode (`.env.mock`) |
| `npm run typecheck` | `tsc --noEmit` (strict) |
| `npm run lint` | ESLint (typescript-eslint) |
| `npm test` | Vitest unit tests (FIFO preview, formatting, mock adapter flows, live adapter routes) |
| `npm run build` | Typecheck + production build to `dist/` (live mode; demo code is excluded) |
| `npm run check` | All of the above |
| `npx vite build --mode mock` | Static demo build (includes the mock adapter) |

`dist/` is a static site. Serve it from any web server, or from Flask's static folder, and set `VITE_API_BASE_URL`
at build time.

## 6. Project structure

```
frontend/
  index.html                 page shell (markup for the original market views)
  .env.example  .env.mock    configuration
  src/
    main.ts                  boot + wiring
    config.ts                reads VITE_* settings
    router.ts                hash routes (#portfolio/trades, #arena/3, …)
    types/models.ts          TypeScript interfaces for every API object
    api/
      contract.ts            MarketPulseApi interface (what any backend adapter must provide)
      http.ts                LIVE adapter: every backend URL lives here
      mock/mockApi.ts        MOCK adapter: in-browser demo implementation (demo only)
      mock/demoData.ts       labelled demo data (synthetic companies, demo users)
      index.ts               picks the adapter from VITE_API_MODE
      errors.ts token.ts     ApiError, bearer-token storage
    state/                   session (signed-in user, roles), market data cache
    lib/                     format.ts (₹, %, dates), fifoPreview.ts (browser FIFO estimate), dom.ts, money.ts
    components/              ui.ts (modal, toast, tabs, chips, states), charts.ts, companyPicker.ts,
                             authUi.ts, notifications.ts (bell), demoPanel.ts (mock only)
    pages/                   overview.ts (existing market pages), portfolio.ts, alerts.ts, arena.ts
    styles/                  base.css (original design tokens), features.css
  tests/                     *.test.ts (Vitest)
```

Pages never call `fetch` directly. They call the `api` object, whose type is `MarketPulseApi`. Switching from mock
to the real backend is a configuration change, not a code change.
