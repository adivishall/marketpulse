"""Run from backend-handoff/reference:   python -m pytest -q"""
from datetime import datetime, timedelta
from decimal import Decimal as D
from pathlib import Path

import pytest

from mp import alerts, competitions, ledger, market
from mp.db import connect_sqlite
from mp.errors import ApiError
from mp.ledger import COMPETITION, PERSONAL
from mp.seed import set_quote

SCHEMA = (Path(__file__).resolve().parents[1] / "mp" / "schema_sqlite.sql").read_text()
T0 = datetime(2026, 11, 10, 5, 0, 0)  # 10:30 IST


@pytest.fixture
def db(tmp_path):
    d = connect_sqlite(str(tmp_path / "t.sqlite3"))
    d.conn.executescript(SCHEMA)
    d.x("INSERT INTO sectors (sector_name) VALUES ('IT')")
    for i, tk in enumerate(["TCS", "INFY", "XYZ"], 1):
        d.x("INSERT INTO companies (company_id, company_name, ticker, sector_id) VALUES (?, ?, ?, 1)", (i, tk + " Ltd", tk))
    for uid, name in [(1, "alice"), (2, "bob"), (3, "carol"), (9, "admin")]:
        d.x("INSERT INTO users (user_id, username, password_hash, created_at) VALUES (?, ?, 'x', ?)", (uid, name, T0))
        d.x("INSERT INTO portfolios (portfolio_id, user_id, cash_balance, created_at, updated_at) VALUES (?, ?, 100000, ?, ?)",
            (uid, uid, T0, T0))
    d.x("INSERT INTO user_roles (user_id, role, granted_at) VALUES (9, 'admin', ?)", (T0,))
    # previous-day closes for % alerts
    for cid, close in [(1, 100), (2, 1000)]:
        d.x("INSERT INTO stock_prices (company_id, trade_date, close_price) VALUES (?, ?, ?)", (cid, "2026-11-09", close))
    return d


def q(db, cid, price, t):
    set_quote(db, cid, D(str(price)), t)


def buy(db, acct, cid, n, price, t, L=PERSONAL):
    q(db, cid, price, t)
    return ledger.execute_trade(db, L, acct, cid, "BUY", n, now=t)


def sell(db, acct, cid, n, price, t, L=PERSONAL):
    q(db, cid, price, t)
    return ledger.execute_trade(db, L, acct, cid, "SELL", n, now=t)


# ------------------------------------------------------------------ FIFO

def test_fifo_example_from_brief(db):
    buy(db, 1, 1, 5, 100, T0)
    buy(db, 1, 1, 5, 120, T0 + timedelta(minutes=1))
    r = sell(db, 1, 1, 7, 130, T0 + timedelta(minutes=2))
    assert r["realized_pl"] == D("170.00")
    assert [(a["quantity"], a["realized_pl"], a["lot_status"]) for a in r["allocations"]] == [
        (5, D("150.00"), "CLOSED"), (2, D("20.00"), "PARTIALLY_SOLD")]
    lots = ledger.list_lots(db, PERSONAL, 1, now=T0 + timedelta(minutes=2))
    by_price = {l["purchase_price"]: l for l in lots["lots"]}
    assert by_price[D("100.00")]["remaining_quantity"] == 0 and by_price[D("100.00")]["lot_status"] == "CLOSED"
    l2 = by_price[D("120.00")]
    assert (l2["remaining_quantity"], l2["remaining_cost"], l2["current_value"], l2["unrealized_pl"], l2["return_pct"]) == \
        (3, D("360.00"), D("390.00"), D("30.00"), D("8.33"))
    h = db.one("SELECT quantity, average_buy_price FROM holdings WHERE portfolio_id = 1 AND company_id = 1")
    assert h["quantity"] == 3 and D(h["average_buy_price"]) == D("120.00")
    s = lots["summary"]
    assert s["total_realized_pl"] == D("170.00") and s["total_unrealized_pl"] == D("30.00") and s["open_trades"] == 1
    cash = D(db.one("SELECT cash_balance FROM portfolios WHERE portfolio_id = 1")["cash_balance"])
    assert cash == D("100000") - 500 - 600 + 910


def test_three_lots_same_company_shown_separately(db):
    for i, (n, p) in enumerate([(5, 3500), (3, 3600), (2, 3450)]):
        buy(db, 1, 1, n, p, T0 + timedelta(days=i))
    q(db, 1, 3520, T0 + timedelta(days=3))
    lots = ledger.list_lots(db, PERSONAL, 1, now=T0 + timedelta(days=3))["lots"]
    assert sorted((l["original_quantity"], l["unrealized_pl"]) for l in lots) == [(2, D("140.00")), (3, D("-240.00")), (5, D("100.00"))]
    s = ledger.list_lots(db, PERSONAL, 1, now=T0 + timedelta(days=3))["summary"]
    assert s["profitable_trades"] == 2 and s["loss_making_trades"] == 1
    assert s["best_trade"]["return_pct"] == D("2.03") and s["worst_trade"]["return_pct"] == D("-2.22")


def test_sell_more_than_held_rolls_back(db):
    buy(db, 1, 1, 2, 100, T0)
    with pytest.raises(ApiError) as e:
        sell(db, 1, 1, 3, 100, T0 + timedelta(minutes=1))
    assert e.value.code == "INSUFFICIENT_SHARES"
    assert db.one("SELECT COUNT(*) AS n FROM transactions")["n"] == 1
    assert db.one("SELECT remaining_quantity FROM purchase_lots")["remaining_quantity"] == 2


def test_insufficient_funds_and_stale_price(db):
    q(db, 1, 60000, T0)
    with pytest.raises(ApiError) as e:
        ledger.execute_trade(db, PERSONAL, 1, 1, "BUY", 2, now=T0)
    assert e.value.code == "INSUFFICIENT_FUNDS"
    with pytest.raises(ApiError) as e:
        ledger.execute_trade(db, PERSONAL, 1, 1, "BUY", 1, now=T0 + timedelta(hours=2))
    assert e.value.code == "STALE_PRICE"
    for bad in (0, -1, 1.5, "abc", "2.5"):
        with pytest.raises(ApiError):
            ledger.execute_trade(db, PERSONAL, 1, 1, "BUY", bad, now=T0)


def test_detail_includes_sale_allocations_and_is_owner_scoped(db):
    buy(db, 1, 1, 5, 100, T0)
    sell(db, 1, 1, 2, 110, T0 + timedelta(minutes=1))
    lot_id = db.one("SELECT lot_id FROM purchase_lots")["lot_id"]
    d = ledger.lot_detail(db, PERSONAL, 1, lot_id, now=T0 + timedelta(minutes=1))
    assert d["lot_status"] == "PARTIALLY_SOLD" and len(d["sale_allocations"]) == 1 and d["realized_pl"] == D("20.00")
    with pytest.raises(ApiError):
        ledger.lot_detail(db, PERSONAL, 2, lot_id)


# ------------------------------------------------------------------ alerts

def test_price_above_fires_once_on_crossing(db):
    q(db, 1, 95, T0)
    a = alerts.create_alert(db, 1, {"company_id": 1, "alert_type": "PRICE_ABOVE", "target_value": 100}, now=T0)
    q(db, 1, 99, T0 + timedelta(minutes=1)); alerts.evaluate_alerts(db, now=T0 + timedelta(minutes=1))
    assert alerts.list_notifications(db, 1)["unread_count"] == 0
    q(db, 1, 101, T0 + timedelta(minutes=2)); st = alerts.evaluate_alerts(db, now=T0 + timedelta(minutes=2))
    assert st["triggered"] == 1
    alerts.evaluate_alerts(db, now=T0 + timedelta(minutes=2))  # same quote again
    q(db, 1, 105, T0 + timedelta(minutes=3)); alerts.evaluate_alerts(db, now=T0 + timedelta(minutes=3))
    n = alerts.list_notifications(db, 1)
    assert n["unread_count"] == 1 and "₹101.00" in n["notifications"][0]["title"]
    assert alerts.get_alert(db, 1, a["alert_id"])["alert_status"] == "TRIGGERED"
    assert alerts.list_notifications(db, 2)["unread_count"] == 0  # user-specific


def test_already_above_does_not_fire_until_real_crossing(db):
    q(db, 1, 110, T0)
    alerts.create_alert(db, 1, {"company_id": 1, "alert_type": "PRICE_ABOVE", "target_value": 100}, now=T0)
    q(db, 1, 112, T0 + timedelta(minutes=1)); alerts.evaluate_alerts(db, now=T0 + timedelta(minutes=1))
    assert alerts.list_notifications(db, 1)["unread_count"] == 0
    q(db, 1, 98, T0 + timedelta(minutes=2)); alerts.evaluate_alerts(db, now=T0 + timedelta(minutes=2))
    q(db, 1, 100, T0 + timedelta(minutes=3)); alerts.evaluate_alerts(db, now=T0 + timedelta(minutes=3))
    assert alerts.list_notifications(db, 1)["unread_count"] == 1


def test_price_below_and_stale_quotes_are_ignored(db):
    q(db, 2, 1010, T0)
    alerts.create_alert(db, 1, {"company_id": 2, "alert_type": "PRICE_BELOW", "target_value": 1000}, now=T0)
    q(db, 2, 990, T0 + timedelta(minutes=1))
    st = alerts.evaluate_alerts(db, now=T0 + timedelta(hours=3))  # quote is now stale
    assert st["skipped_stale"] == 1 and st["triggered"] == 0
    st = alerts.evaluate_alerts(db, now=T0 + timedelta(minutes=2))
    assert st["triggered"] == 1


def test_pct_change_prev_close(db):
    q(db, 1, 101, T0)  # prev close 100 => +1%
    alerts.create_alert(db, 1, {"company_id": 1, "alert_type": "PCT_CHANGE", "target_value": 3}, now=T0)
    q(db, 1, 102.5, T0 + timedelta(minutes=1)); alerts.evaluate_alerts(db, now=T0 + timedelta(minutes=1))
    assert alerts.list_notifications(db, 1)["unread_count"] == 0
    q(db, 1, 103.2, T0 + timedelta(minutes=2)); alerts.evaluate_alerts(db, now=T0 + timedelta(minutes=2))
    assert alerts.list_notifications(db, 1)["unread_count"] == 1
    q(db, 2, 1000, T0)
    alerts.create_alert(db, 1, {"company_id": 2, "alert_type": "PCT_CHANGE", "target_value": -2,
                                "reference_period": "SINCE_CREATED"}, now=T0)
    q(db, 2, 979, T0 + timedelta(minutes=3)); alerts.evaluate_alerts(db, now=T0 + timedelta(minutes=3))
    assert alerts.list_notifications(db, 1)["unread_count"] == 2


def test_day_high_once_per_session_and_needs_data(db):
    q(db, 1, 100, T0)
    alerts.create_alert(db, 1, {"company_id": 1, "alert_type": "DAY_HIGH"}, now=T0)
    for i, p in enumerate([101, 102, 103], 1):
        q(db, 1, p, T0 + timedelta(minutes=i)); alerts.evaluate_alerts(db, now=T0 + timedelta(minutes=i))
    assert alerts.list_notifications(db, 1)["unread_count"] == 1
    t = T0 + timedelta(days=1)
    q(db, 1, 104, t); alerts.evaluate_alerts(db, now=t)                 # new session: baseline only
    q(db, 1, 105, t + timedelta(minutes=1)); alerts.evaluate_alerts(db, now=t + timedelta(minutes=1))
    assert alerts.list_notifications(db, 1)["unread_count"] == 2
    db.x("UPDATE quotes SET day_high = NULL, last_updated = ? WHERE company_id = 1", (t + timedelta(minutes=2),))
    st = alerts.evaluate_alerts(db, now=t + timedelta(minutes=2))
    assert st["skipped_no_data"] == 1


def test_pause_resume_edit_delete_and_ownership(db):
    q(db, 1, 95, T0)
    a = alerts.create_alert(db, 1, {"company_id": 1, "alert_type": "PRICE_ABOVE", "target_value": 100}, now=T0)
    alerts.set_paused(db, 1, a["alert_id"], True, now=T0)
    q(db, 1, 101, T0 + timedelta(minutes=1)); alerts.evaluate_alerts(db, now=T0 + timedelta(minutes=1))
    alerts.set_paused(db, 1, a["alert_id"], False, now=T0 + timedelta(minutes=1))  # rebaselines at 101
    q(db, 1, 102, T0 + timedelta(minutes=2)); alerts.evaluate_alerts(db, now=T0 + timedelta(minutes=2))
    assert alerts.list_notifications(db, 1)["unread_count"] == 0
    upd = alerts.update_alert(db, 1, a["alert_id"], {"target_value": 110}, now=T0 + timedelta(minutes=2))
    assert upd["target_value"] == D("110.00")
    with pytest.raises(ApiError):
        alerts.get_alert(db, 2, a["alert_id"])
    with pytest.raises(ApiError):
        alerts.delete_alert(db, 2, a["alert_id"])
    alerts.delete_alert(db, 1, a["alert_id"])
    assert alerts.list_alerts(db, 1)["alerts"] == []


def test_mark_read(db):
    q(db, 1, 95, T0)
    alerts.create_alert(db, 1, {"company_id": 1, "alert_type": "PRICE_ABOVE", "target_value": 100}, now=T0)
    alerts.create_alert(db, 1, {"company_id": 1, "alert_type": "PRICE_ABOVE", "target_value": 99}, now=T0)
    q(db, 1, 101, T0 + timedelta(minutes=1)); alerts.evaluate_alerts(db, now=T0 + timedelta(minutes=1))
    n = alerts.list_notifications(db, 1)
    assert n["unread_count"] == 2
    with pytest.raises(ApiError):
        alerts.mark_read(db, 2, n["notifications"][0]["notification_id"])
    alerts.mark_read(db, 1, n["notifications"][0]["notification_id"])
    assert alerts.list_notifications(db, 1)["unread_count"] == 1
    alerts.mark_read(db, 1)
    assert alerts.list_notifications(db, 1)["unread_count"] == 0


# ------------------------------------------------------------- competitions

ADMIN = {"user_id": 9, "username": "admin", "roles": ["admin"]}
U = lambda i: {"user_id": i, "username": f"u{i}", "roles": []}


def mk(db, **kw):
    p = {"competition_name": "Test Cup", "starting_balance": 50000, "start_date": T0 + timedelta(days=1),
         "end_date": T0 + timedelta(days=8), "max_participants": 2}
    p.update(kw)
    return competitions.create_competition(db, ADMIN, p, now=T0)


def test_only_creators_can_create(db):
    with pytest.raises(ApiError) as e:
        competitions.create_competition(db, U(1), {"competition_name": "x"}, now=T0)
    assert e.value.status == 403


def test_join_rules(db):
    c = mk(db)
    cid = c["competition_id"]
    competitions.join(db, U(1), cid, now=T0)
    with pytest.raises(ApiError) as e:
        competitions.join(db, U(1), cid, now=T0)
    assert e.value.code == "ALREADY_JOINED"
    competitions.join(db, U(2), cid, now=T0)
    with pytest.raises(ApiError) as e:
        competitions.join(db, U(3), cid, now=T0)
    assert e.value.code == "COMPETITION_FULL"
    c2 = mk(db, max_participants=None)
    with pytest.raises(ApiError) as e:
        competitions.join(db, U(3), c2["competition_id"], now=T0 + timedelta(days=2))
    assert e.value.code == "JOIN_DEADLINE_PASSED"
    c3 = mk(db, allow_late_join=True)
    competitions.join(db, U(3), c3["competition_id"], now=T0 + timedelta(days=2))
    with pytest.raises(ApiError) as e:
        competitions.join(db, U(1), c3["competition_id"], now=T0 + timedelta(days=9))
    assert e.value.code == "COMPETITION_CLOSED"


def test_private_competition_requires_code_and_is_hidden(db):
    c = mk(db, competition_type="PRIVATE", invitation_code="SECRET99")
    assert c["invitation_code"] == "SECRET99"
    stored = db.one("SELECT invitation_code_hash FROM competitions")["invitation_code_hash"]
    assert "SECRET99" not in stored
    assert all(x["competition_id"] != c["competition_id"] for x in competitions.list_competitions(db, U(1), now=T0)["competitions"])
    with pytest.raises(ApiError):
        competitions.get_competition(db, U(1), c["competition_id"], now=T0)
    with pytest.raises(ApiError) as e:
        competitions.join(db, U(1), c["competition_id"], "WRONG123", now=T0)
    assert e.value.code == "INVALID_INVITATION_CODE"
    competitions.join_by_code(db, U(1), "secret99", now=T0)
    assert competitions.get_competition(db, U(1), c["competition_id"], now=T0)["is_joined"]


def test_competition_portfolio_is_separate_and_trading_window_enforced(db):
    c = mk(db, max_participants=None)
    cid = c["competition_id"]
    competitions.join(db, U(1), cid, now=T0)
    q(db, 1, 100, T0)
    with pytest.raises(ApiError) as e:
        competitions.trade(db, U(1), cid, 1, "BUY", 10, now=T0)
    assert e.value.code == "COMPETITION_NOT_ACTIVE"
    with pytest.raises(ApiError) as e:
        competitions.trade(db, U(2), cid, 1, "BUY", 10, now=T0 + timedelta(days=2))
    assert e.value.code == "NOT_A_PARTICIPANT"
    t = T0 + timedelta(days=2)
    q(db, 1, 100, t)
    competitions.trade(db, U(1), cid, 1, "BUY", 10, now=t)
    personal = ledger.account_summary(db, PERSONAL, 1, now=t)
    assert personal["cash_balance"] == D("100000.00") and personal["holdings"] == []
    comp = competitions.portfolio(db, U(1), cid, now=t)
    assert comp["cash_balance"] == D("49000.00") and comp["holdings"][0]["quantity"] == 10
    q(db, 1, 120, t + timedelta(minutes=1))
    competitions.trade(db, U(1), cid, 1, "SELL", 4, now=t + timedelta(minutes=1))
    lots = ledger.list_lots(db, COMPETITION, comp_id(db, cid, 1), now=t + timedelta(minutes=1))
    assert lots["summary"]["total_realized_pl"] == D("80.00")
    assert db.one("SELECT COUNT(*) AS n FROM purchase_lots")["n"] == 0


def comp_id(db, cid, uid):
    return db.one("SELECT competition_portfolio_id FROM competition_portfolios WHERE competition_id = ? AND user_id = ?",
                  (cid, uid))["competition_portfolio_id"]


def test_leaderboard_ranks_by_return_and_flags_stale(db):
    c = mk(db, max_participants=None)
    cid = c["competition_id"]
    for u in (1, 2, 3):
        competitions.join(db, U(u), cid, now=T0)
    t = T0 + timedelta(days=2)
    q(db, 1, 100, t); q(db, 2, 1000, t)
    competitions.trade(db, U(1), cid, 1, "BUY", 100, now=t)   # 10,000 in stock 1
    competitions.trade(db, U(2), cid, 2, "BUY", 10, now=t)    # 10,000 in stock 2
    q(db, 1, 110, t + timedelta(minutes=5)); q(db, 2, 950, t + timedelta(minutes=5))
    lb = competitions.leaderboard(db, cid, now=t + timedelta(minutes=5))
    rows = {r["user_id"]: r for r in lb["rows"]}
    assert [r["user_id"] for r in lb["rows"]] == [1, 3, 2]
    assert rows[1]["portfolio_value"] == D("51000.00") and rows[1]["return_pct"] == D("2.00")
    assert rows[2]["return_pct"] == D("-1.00") and rows[3]["return_pct"] == D("0.00") and rows[1]["trade_count"] == 1
    lb2 = competitions.leaderboard(db, cid, now=t + timedelta(hours=3))
    assert lb2["rows"][0]["stale_tickers"] == ["TCS"]


def test_backfill_replays_old_trades(db):
    from mp.backfill import backfill
    # simulate pre-migration data: transactions + holdings but no lots
    rows = [(1, "BUY", 5, 100, T0), (1, "BUY", 5, 120, T0 + timedelta(minutes=1)), (1, "SELL", 7, 130, T0 + timedelta(minutes=2))]
    for cid, side, n, p, t in rows:
        db.x("INSERT INTO transactions (portfolio_id, company_id, transaction_type, quantity, price_per_share, total_amount, "
             "transaction_time) VALUES (1, ?, ?, ?, ?, ?, ?)", (cid, side, n, D(p), D(n * p), t))
    db.x("INSERT INTO holdings (portfolio_id, company_id, quantity, average_buy_price, updated_at) VALUES (1, 1, 3, 120, ?)", (T0,))
    db.x("INSERT INTO holdings (portfolio_id, company_id, quantity, average_buy_price, updated_at) VALUES (1, 2, 4, 900, ?)", (T0,))
    assert backfill(db, dry_run=True)[0]["status"] == "backfilled"
    assert db.one("SELECT COUNT(*) AS n FROM purchase_lots")["n"] == 0
    rep = backfill(db)
    assert rep[0]["lots"] == 2 and rep[0]["allocations"] == 2
    q(db, 1, 130, T0 + timedelta(minutes=3)); q(db, 2, 950, T0 + timedelta(minutes=3))
    s = ledger.list_lots(db, PERSONAL, 1, now=T0 + timedelta(minutes=3))["summary"]
    assert s["total_realized_pl"] == D("170.00") and s["total_unrealized_pl"] == D("230.00")  # 3*10 + 4*50
    assert backfill(db)[0]["status"].startswith("skipped")
