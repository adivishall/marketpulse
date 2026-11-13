"""DEV seed data + market simulator. All prices here are SYNTHETIC test data.

Dev accounts (local testing only):
    admin / admin12345   (role: admin — can create competitions, run dev tools)
    demo  / demo12345    (ordinary user with sample trades, alerts and competitions)
    asha, rohan, meera, kabir, zoya / player12345   (competition opponents)
"""
from __future__ import annotations

import random
from datetime import datetime, timedelta
from decimal import Decimal

from werkzeug.security import generate_password_hash

from . import alerts, competitions, ledger, market
from .db import utcnow
from .ledger import COMPETITION, PERSONAL, money

COMPANIES = [  # name, ticker, sector, reference price
    ("Tata Consultancy Services", "TCS", "Information Technology", 3520),
    ("Infosys", "INFY", "Information Technology", 1535),
    ("Wipro", "WIPRO", "Information Technology", 296),
    ("Reliance Industries", "RELIANCE", "Energy", 1385),
    ("Oil and Natural Gas Corporation", "ONGC", "Energy", 247),
    ("HDFC Bank", "HDFCBANK", "Banking", 1655),
    ("ICICI Bank", "ICICIBANK", "Banking", 1288),
    ("State Bank of India", "SBIN", "Banking", 822),
    ("Hindustan Unilever", "HINDUNILVR", "FMCG", 2452),
    ("ITC", "ITC", "FMCG", 431),
    ("Sun Pharmaceutical Industries", "SUNPHARMA", "Pharmaceuticals", 1748),
    ("Tata Motors", "TATAMOTORS", "Automobile", 718),
]


def set_quote(db, cid: int, price: Decimal, ts: datetime, write_history: bool = True, rng=random) -> None:
    price = money(price)
    with db.transaction():
        q = db.one("SELECT * FROM quotes WHERE company_id = ?", (cid,))
        same = q and q["last_updated"] and market.session_date(q["last_updated"]) == market.session_date(ts)
        if same:
            o, hi, lo, vol = q["open_price"], max(Decimal(q["day_high"]), price), min(Decimal(q["day_low"]), price), (q["volume"] or 0) + rng.randint(1000, 20000)
        else:
            o, hi, lo, vol = price, price, price, rng.randint(1000, 20000)
        if q:
            db.x("UPDATE quotes SET current_price = ?, open_price = ?, day_high = ?, day_low = ?, volume = ?, last_updated = ? "
                 "WHERE company_id = ?", (price, o, hi, lo, vol, ts, cid))
        else:
            db.x("INSERT INTO quotes (company_id, current_price, open_price, day_high, day_low, volume, last_updated) "
                 "VALUES (?, ?, ?, ?, ?, ?, ?)", (cid, price, o, hi, lo, vol, ts))
        if write_history:
            d = market.session_date(ts)
            if db.one("SELECT 1 AS x FROM stock_prices WHERE company_id = ? AND trade_date = ?", (cid, d)):
                db.x("UPDATE stock_prices SET high_price = ?, low_price = ?, close_price = ?, volume = ? "
                     "WHERE company_id = ? AND trade_date = ?", (hi, lo, price, vol, cid, d))
            else:
                db.x("INSERT INTO stock_prices (company_id, trade_date, open_price, high_price, low_price, close_price, volume) "
                     "VALUES (?, ?, ?, ?, ?, ?, ?)", (cid, d, o, hi, lo, price, vol))


def tick(db, now: datetime | None = None, rng=random) -> dict:
    """Simulated market-data update: store new quotes, THEN evaluate alerts.
    The real yfinance updater should call alerts.evaluate_alerts the same way."""
    now = now or utcnow()
    rows = db.q("SELECT company_id, current_price FROM quotes")
    for r in rows:
        p = Decimal(r["current_price"]) * Decimal(str(1 + rng.gauss(0, 0.0035)))
        set_quote(db, r["company_id"], p, now, rng=rng)
    return {"updated": len(rows), "quote_time": now.isoformat() + "Z", "alert_evaluation": alerts.evaluate_alerts(db, now=now)}


def _hist_close(db, cid, when):
    r = db.one("SELECT close_price FROM stock_prices WHERE company_id = ? AND trade_date <= ? ORDER BY trade_date DESC LIMIT 1",
               (cid, market.session_date(when)))
    return Decimal(r["close_price"])


def seed(db, now: datetime | None = None) -> None:
    rng = random.Random(42)
    now = now or utcnow()
    today = market.session_date(now)
    with db.transaction():
        sectors = {}
        for _, _, s, _ in COMPANIES:
            if s not in sectors:
                sectors[s] = db.x("INSERT INTO sectors (sector_name) VALUES (?)", (s,))
        ids = {}
        for name, tk, s, _ in COMPANIES:
            ids[tk] = db.x("INSERT INTO companies (company_name, ticker, sector_id, exchange) VALUES (?, ?, ?, 'NSE')",
                           (name, tk, sectors[s]))
        # ~300 weekday sessions of synthetic history ending yesterday
        days, d = [], today - timedelta(days=1)
        while len(days) < 300:
            if d.weekday() < 5:
                days.append(d)
            d -= timedelta(days=1)
        for name, tk, s, ref in COMPANIES:
            close = Decimal(ref)
            for day in days:  # walk backwards from the reference price
                o = close * Decimal(str(1 + rng.gauss(0, 0.004)))
                hi = max(o, close) * Decimal(str(1 + abs(rng.gauss(0, 0.006))))
                lo = min(o, close) * Decimal(str(1 - abs(rng.gauss(0, 0.006))))
                db.x("INSERT INTO stock_prices (company_id, trade_date, open_price, high_price, low_price, close_price, volume) "
                     "VALUES (?, ?, ?, ?, ?, ?, ?)", (ids[tk], day, money(o), money(hi), money(lo), money(close),
                                                      rng.randint(400_000, 9_000_000)))
                close = close / Decimal(str(1 + rng.gauss(0.0004, 0.013)))
        users = {}
        for u, pw in [("admin", "admin12345"), ("demo", "demo12345")] + [(p, "player12345") for p in ("asha", "rohan", "meera", "kabir", "zoya")]:
            users[u] = db.x("INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)",
                            (u, generate_password_hash(pw), now - timedelta(days=60)))
            db.x("INSERT INTO portfolios (user_id, cash_balance, created_at, updated_at) VALUES (?, ?, ?, ?)",
                 (users[u], Decimal("100000.00"), now - timedelta(days=60), now - timedelta(days=60)))
        db.x("INSERT INTO user_roles (user_id, role, granted_at) VALUES (?, 'admin', ?)", (users["admin"], now))

    def at(days_ago: float, hour_ist=11.0):
        base = datetime.combine(today - timedelta(days=days_ago), datetime.min.time())
        return base + timedelta(hours=hour_ist) - market.IST

    def pf(u):
        return db.one("SELECT portfolio_id FROM portfolios WHERE user_id = ?", (users[u],))["portfolio_id"]

    def trade(L, acct, tk, side, qty, when, price=None):
        p = price if price is not None else _hist_close(db, ids[tk], when) * Decimal(str(1 + rng.gauss(0, 0.004)))
        set_quote(db, ids[tk], Decimal(p), when, write_history=False, rng=rng)
        return ledger.execute_trade(db, L, acct, ids[tk], side, qty, now=when)

    # --- demo's personal portfolio: three TCS lots (the brief's example), FIFO sells, a closed lot
    demo = pf("demo")
    trade(PERSONAL, demo, "TCS", "BUY", 5, at(9), Decimal("3500"))
    trade(PERSONAL, demo, "TCS", "BUY", 3, at(7), Decimal("3600"))
    trade(PERSONAL, demo, "TCS", "BUY", 2, at(5), Decimal("3450"))
    trade(PERSONAL, demo, "INFY", "BUY", 10, at(30))
    trade(PERSONAL, demo, "INFY", "BUY", 8, at(20))
    trade(PERSONAL, demo, "INFY", "SELL", 12, at(6))  # consumes lot 1 fully, lot 2 partially
    trade(PERSONAL, demo, "RELIANCE", "BUY", 6, at(25))
    trade(PERSONAL, demo, "RELIANCE", "SELL", 6, at(4))  # closed lot
    trade(PERSONAL, demo, "HDFCBANK", "BUY", 4, at(15))
    trade(PERSONAL, demo, "ITC", "BUY", 40, at(12))
    trade(PERSONAL, demo, "SUNPHARMA", "BUY", 3, at(3))

    # --- competitions
    admin = {"user_id": users["admin"], "username": "admin", "roles": ["admin"]}
    who = lambda u: {"user_id": users[u], "username": u, "roles": []}
    players = ["demo", "asha", "rohan", "meera", "kabir", "zoya"]

    done = competitions.create_competition(db, admin, {
        "competition_name": "October Warm-up", "description": "A two-week practice round for the finance club.",
        "starting_balance": 50000, "start_date": at(40, 9), "end_date": at(26, 15.5), "max_participants": 20},
        now=at(42))
    for u in players[:5]:
        competitions.join(db, who(u), done["competition_id"], now=at(41))
    for u, tk, q in [("demo", "TCS", 6), ("asha", "SBIN", 40), ("rohan", "TATAMOTORS", 50), ("meera", "ITC", 90), ("kabir", "WIPRO", 120)]:
        cpid = competitions.portfolio_id_for(db, who(u), done["competition_id"])
        trade(COMPETITION, cpid, tk, "BUY", q, at(38))

    bull = competitions.create_competition(db, admin, {
        "competition_name": "Campus Bull Run", "description": "Open to every student. Biggest return in two weeks wins bragging rights.",
        "starting_balance": 100000, "start_date": at(4, 9.25), "end_date": at(-10, 15.5), "max_participants": 50,
        "allow_late_join": False}, now=at(6))
    for u in players[1:]:
        competitions.join(db, who(u), bull["competition_id"], now=at(5))
    plays = {"asha": [("TCS", 10), ("INFY", 20)], "rohan": [("TATAMOTORS", 80), ("SBIN", 30)],
             "meera": [("HINDUNILVR", 15), ("ITC", 60)], "kabir": [("RELIANCE", 30), ("ONGC", 100)],
             "zoya": [("SUNPHARMA", 20), ("ICICIBANK", 25)]}
    for u, buys in plays.items():
        cpid = competitions.portfolio_id_for(db, who(u), bull["competition_id"])
        for tk, q in buys:
            trade(COMPETITION, cpid, tk, "BUY", q, at(3))
    cpid = competitions.portfolio_id_for(db, who("rohan"), bull["competition_id"])
    trade(COMPETITION, cpid, "TATAMOTORS", "SELL", 30, at(1))

    priv = competitions.create_competition(db, admin, {
        "competition_name": "Finance Club Private League", "description": "Members only. Ask the club secretary for the code.",
        "starting_balance": 200000, "start_date": at(2, 9.25), "end_date": at(-20, 15.5), "max_participants": 12,
        "competition_type": "PRIVATE", "invitation_code": "FINCLUB26", "allow_late_join": True}, now=at(3))
    for u in ("demo", "meera", "zoya"):
        competitions.join(db, who(u), priv["competition_id"], "FINCLUB26", now=at(2.5))
    cpid = competitions.portfolio_id_for(db, who("demo"), priv["competition_id"])
    trade(COMPETITION, cpid, "HDFCBANK", "BUY", 30, at(1))
    trade(COMPETITION, cpid, "HDFCBANK", "BUY", 20, at(0.5))

    competitions.create_competition(db, admin, {
        "competition_name": "Diwali Dalal Street Sprint", "description": "A one-week sprint starting soon. Join before the bell.",
        "starting_balance": 50000, "start_date": now + timedelta(days=2), "end_date": now + timedelta(days=9),
        "max_participants": 100}, now=now)

    # --- fresh quotes for "today", then alerts for demo
    for name, tk, s, ref in COMPANIES:
        set_quote(db, ids[tk], Decimal(ref), now - timedelta(minutes=3), rng=rng)
    u = users["demo"]
    alerts.create_alert(db, u, {"company_id": ids["TCS"], "alert_type": "PRICE_ABOVE", "target_value": 3600,
                                "description": "Book profit on the 12 Nov lot"}, now=now - timedelta(minutes=2))
    alerts.create_alert(db, u, {"company_id": ids["INFY"], "alert_type": "PRICE_BELOW", "target_value": 1500},
                        now=now - timedelta(minutes=2))
    alerts.create_alert(db, u, {"company_id": ids["RELIANCE"], "alert_type": "PCT_CHANGE", "target_value": 3,
                                "reference_period": "PREV_CLOSE"}, now=now - timedelta(minutes=2))
    alerts.create_alert(db, u, {"company_id": ids["SBIN"], "alert_type": "DAY_HIGH"}, now=now - timedelta(minutes=2))
    paused = alerts.create_alert(db, u, {"company_id": ids["ITC"], "alert_type": "PRICE_BELOW", "target_value": 420},
                                 now=now - timedelta(minutes=2))
    alerts.set_paused(db, u, paused["alert_id"], True, now=now - timedelta(minutes=2))
    alerts.create_alert(db, u, {"company_id": ids["WIPRO"], "alert_type": "PRICE_ABOVE", "target_value": 300,
                                "notification_preference": "IN_APP"}, now=now - timedelta(minutes=2))
    # a genuine crossing so the notification centre has something real in it
    set_quote(db, ids["WIPRO"], Decimal("301.40"), now - timedelta(minutes=1), rng=rng)
    alerts.evaluate_alerts(db, now=now - timedelta(minutes=1))
