# MarketPulse

NSE stock analysis dashboard (Flask + MySQL backend, vanilla JS frontend) with three new features:

1. **My Portfolio → Individual Trade Performance**: every purchase is tracked as its own lot with remaining
   quantity, unrealized/realized P/L and return %, using **FIFO** sell matching.
2. **Smart Alerts**: price above/below, % move and new day-high/low alerts, evaluated on the server after each
   market-data update, with an in-app notification centre and optional browser pop-ups.
3. **Trading Arena**: virtual trading competitions, each with its own separate portfolio, a server-computed
   leaderboard (podium + table), and public or private (invitation-code) entry.

## Folder layout

```
frontend/                 the web app (open via the backend; no build step)
  index.html
  css/style.css           original styles
  css/features.css        styles for the new features
  js/api.js               all API calls (API_BASE lives here)
  js/app.js, charts.js    original views (+ hash routing, new charts)
  js/ui.js, auth.js       shared helpers, sign-in
  js/portfolio.js         portfolio + Individual Trade Performance + trade ticket (reused by the Arena)
  js/alerts.js, notify.js Smart Alerts + notification centre
  js/arena.js             Trading Arena
  js/main.js              startup
backend-handoff/          for the backend: migrations, API contract, reference implementation, tests
```

## Run it locally

The frontend needs the API. To try everything without the real backend, use the reference server:

```bash
cd backend-handoff/reference
pip install -r requirements.txt
PORT=5050 python -m mp.app
```
Open http://127.0.0.1:5050 and sign in as `demo` / `demo12345` (or `admin` / `admin12345` to create competitions).
Prices there are synthetic test data, and the header shows a **DEV · synthetic data** badge.

Against the real backend, serve `frontend/` as before; `js/api.js` points at `http://127.0.0.1:5000`
(override with `window.MP_API_BASE`).

## For the backend

Start with [`backend-handoff/README.md`](backend-handoff/README.md): migrations to run, how to backfill lots for
existing trades, how to plug the reference blueprint into the real Flask app, and where to call the alert evaluator
in the price updater. [`backend-handoff/API_CONTRACT.md`](backend-handoff/API_CONTRACT.md) lists every endpoint.
