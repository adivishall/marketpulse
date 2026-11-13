# MarketPulse (frontend)

NSE stock analysis and virtual trading frontend: TypeScript + Vite, no UI framework. The backend (Flask + MySQL) is
developed separately and connects through the API contract in this repository.

| Document | For |
|---|---|
| [FRONTEND_SETUP.md](FRONTEND_SETUP.md) | Installing, configuring and running the frontend (demo or live) |
| [FRONTEND_FEATURES.md](FRONTEND_FEATURES.md) | Everything the UI does, and what is mocked vs. needs the backend |
| [FRONTEND_BACKEND_HANDOFF.md](FRONTEND_BACKEND_HANDOFF.md) | **Backend developers:** every endpoint, payload, error and TypeScript type the frontend expects |

## Quick start

```bash
cd frontend
npm install
npm run dev:mock      # demo mode, no backend needed: sign in as demo / demo12345
```

Against a real backend:

```bash
cd frontend
cp .env.example .env.local     # set VITE_API_MODE=live and VITE_API_BASE_URL
npm run dev
```

Checks: `npm run check` (typecheck, lint, tests, production build).

## Features

- **Market data:** overview, company detail, sector analysis, historical trends, system status.
- **My Portfolio → Individual Trade Performance:** every purchase tracked separately with FIFO sale allocations,
  realized and unrealized P/L, filters, and a review-and-confirm buy/sell flow with a FIFO preview.
- **Smart Alerts:** five alert types, live preview, edit/pause/resume/reactivate/delete, trigger history, and a
  notification bell with opt-in browser pop-ups.
- **Trading Arena:** competitions with separate competition portfolios, invitation codes, admin-only creation, and a
  server-ranked leaderboard with podium.

> Demo mode uses clearly labelled synthetic data generated in the browser. It is for development and
> demonstrations only. Real prices, trades, FIFO results, alerts and rankings come from the backend.
