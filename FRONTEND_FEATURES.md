# Frontend features

Legend: **Implemented** = works in the UI. **Mocked** = in demo mode the data comes from the in-browser mock
adapter. **Needs backend** = live mode needs the endpoint from `FRONTEND_BACKEND_HANDOFF.md` (section in brackets).

## Market data (existing pages, preserved)
- Overview (KPIs, sortable/paginated company table, sector filter), Company detail with 90-day chart, Sector
  analysis charts, Historical trends (30–1000 records, optional open/high/low), Data & system status (now also shows
  the API mode). *Implemented. Uses the existing market endpoints [§2].*
- Global search, collapsible sidebar, mobile menu, hash URLs for every page (`#trends`, `#portfolio/trades`, `#arena/3`).

## Accounts
- Sign-in / create-account dialog, session restore on reload, sign-out, 401 handling (signs out and shows the prompt again).
- Private pages (My Portfolio, Smart Alerts, Trading Arena) show a sign-in prompt when signed out.
- Admin-only UI (create competition, regenerate invitation code) is driven by `user.roles` from the backend.
  *Needs backend [§1].*

## My Portfolio → Individual Trade Performance
- **Account strip** on every portfolio screen: "Personal account · My Portfolio" vs "Competition account · ‹name›".
- KPIs: cash, holdings value, total value, unrealized P/L (+% on cost), realized P/L.
- **Holdings** tab: table (avg FIFO cost, latest price with ⚠ stale marker, invested, value, P/L, weight) with
  Buy / Sell / Lots shortcuts, an allocation doughnut (including cash), and an unrealized P/L bar chart.
- **Individual Trade Performance** tab:
  - every purchase as its own row: trade #, stock, purchase date and time, shares left / bought, buy price and total,
    current value (qty × latest price), P/L (unrealized, or realized for closed lots), return % with a bar, status
    pill (Open / Partially sold / Closed); green/red edge for profit/loss and muted closed rows;
  - summary cards: open trades, profitable, loss-making (click to filter), best and worst performer (click to open),
    total realized, total unrealized;
  - filters: search, profitable/loss-making, status, date range, sort (newest, oldest, highest/lowest return), reset;
  - expandable detail: purchase info, current performance, realized result, and the **FIFO sale allocations** that
    consumed the lot (sell #, date, shares, sell price, cost basis, proceeds, realized P/L).
- **Transactions** tab: every buy/sell with realized P/L for sells.
- *Implemented. Mocked in demo mode. Needs backend [§3–§5].*

## Buy / sell order flow
1. **Enter:** buy/sell toggle, searchable stock picker (shows latest price), quantity.
2. **Live estimate:** latest price and its age, estimated cost/proceeds, cash available / shares held, cash after order,
   and for sells the **FIFO preview** (which purchases are used, shares from each, estimated P/L per lot and total).
   Validation messages (whole shares only, not enough cash, not enough shares, stale price) disable the next step.
   The estimate source is labelled: server preview, or "calculated in your browser".
3. **Review & confirm:** a summary that names the account being used.
4. **Result:** success with executed price, total, transaction #, new cash, and the FIFO allocation the server applied;
   or the server's error message, with the option to go back.
- *Implemented. FIFO preview works without a backend preview endpoint (browser estimate). Needs backend [§4, §6 optional].*

## Smart Alerts
- KPI tiles (active / triggered / paused / expired, clickable as filters), status chips, company filter.
- Alert cards: icon per type, plain-English condition, optional note, a **progress gauge** (current vs target price,
  % move toward threshold, or day high/low), created/triggered/price-time metadata, stale warnings.
- Actions: **Edit** (active/paused), **Pause**, **Resume**, **Re-activate** (triggered/expired), **Delete** (with confirmation).
- **Create/edit dialog:** stock search, five alert types (price above, price below, % movement with rise/fall and
  reference price, new day high, new day low), target input, description, notification preference, inline validation
  messages, and a **live preview** sentence with warnings (e.g. "already above this target, so it fires only after a
  real crossing", or "no day-high data in feed").
- Trigger history table.
- *Implemented. Mocked (the mock evaluates alerts on simulated price ticks). Needs backend [§7] plus server-side evaluation.*

## Notifications
- Header bell with unread badge, dropdown history (title, message, time, unread dot), click to mark read, "Mark all as
  read", link to Smart Alerts. Toasts for newly arrived notifications, and the alerts page refreshes itself.
- Browser pop-ups: off by default. Permission is requested **only** when the user clicks "Turn on". The status
  (on/off/blocked/unsupported) is shown, and a pop-up appears only for alerts set to "In-app + browser".
- No email.
- *Implemented. Mocked. Needs backend [§8].*

## Trading Arena
- Discovery page: explainer (separate competition portfolios, personal portfolio untouched), join-by-invitation-code
  form, admin-only "Create competition", **My competitions**, and Active / Upcoming / Completed browsing with counts.
- Competition cards: status, private/joined badges, description, starting capital, participants (n / max), dates,
  progress bar, time left or "starts in", my rank and return, and a Join / View / Results action.
- Join flow: confirmation that explains the separate portfolio, or an invitation-code prompt for private competitions.
  Server errors (full, deadline passed, already joined) appear as toasts.
- Competition detail: header with stats and progress; tabs for
  - **Leaderboard:** top-3 podium (gold/silver/bronze), "your rank" banner, full table with your row highlighted, stale-price flags;
  - **My competition portfolio:** the same portfolio component (holdings, trade performance, transactions, order
    ticket) bound to the competition account, plus return-vs-start and rank KPIs. Trading is blocked before the start
    and after the end;
  - **Rules & participants.**
- Create competition (admin/creator): name, description, starting balance, local start/end, max participants,
  public/private with optional code, late joining; validation; the invitation code is shown once with a copy button.
  Creators can regenerate the code.
- *Implemented. Mocked. Needs backend [§9–§11].*

## Demo mode (mock adapter)
- `npm run dev:mock`. DEMO MODE badge, demo accounts in the sign-in dialog, and a **demo controls** dialog (simulate a
  market update, trigger one of my alerts, set a price, reset demo data).
- Synthetic demo data: 12 NSE-style companies with seeded random-walk prices, the brief's three-purchase TCS example,
  FIFO sells, alerts including one already triggered, four competitions (completed, active public, active private with
  code `FINCLUB26`, upcoming).
- Excluded from production (live) builds.

## Visual design
- Light trading-dashboard look: soft gray canvas with blue/green washes, white 24px-radius cards, pill tabs and buttons,
  a black icon rail with a blue active state (a floating bottom bar on phones), large bold figures, and the
  Plus Jakarta Sans typeface (bundled via npm, so no web-font CDN).
- Trading touches: scrolling ticker tape of latest prices, **change vs session open** chips on every quote, market
  breadth bar, top gainer/loser, and a hero "total portfolio value" card.
- Charts: pastel gradient and striped bars with cap lines, rounded doughnut segments with a centre total, a soft-filled
  price line, and dark pill tooltips.

## Quality
- Strict TypeScript, ESLint, 17 unit tests, production build.
- Responsive and checked at 375 / 768 / 1024 / 1440 px with no horizontal page overflow. Wide tables scroll inside
  their card on small screens. The header compacts on phones and tabs scroll sideways.
- Accessibility: skip link, real links in the navigation, `aria-current`, labelled controls, native `<dialog>`
  (focus trap, Esc), keyboard-operable trade rows and company picker, live regions for estimates and toasts,
  `prefers-reduced-motion` respected.
- Loading skeletons, empty states with next actions, inline errors with retry, success/error toasts.
