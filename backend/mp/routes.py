"""Routes for smart alerts, notifications and the Trading Arena.

The request/response shapes match frontend/src/types/models.ts. Login uses the
existing token system of app.py (passed in as `load_user`), and every route runs
on its own MySQL connection opened per request.
"""
from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from functools import wraps

import mysql.connector
from flask import Blueprint, g, jsonify, request
from flask.json.provider import DefaultJSONProvider

from . import alerts, competitions, ledger, market
from .db import DB, utcnow
from .errors import ApiError

features_bp = Blueprint("features", __name__)
_connect = None     # set by init_features: returns a new MySQL connection
_load_user = None   # set by init_features: returns {"user_id", "username", "roles"} or None


class JSON(DefaultJSONProvider):
    """Decimals as numbers, DATETIME values (stored in UTC) as ISO strings with Z."""
    sort_keys = False

    @staticmethod
    def default(o):
        if isinstance(o, Decimal):
            return float(o)
        if isinstance(o, datetime):
            return o.replace(microsecond=0).isoformat() + "Z"
        if isinstance(o, date):
            return o.isoformat()
        return DefaultJSONProvider.default(o)


def init_features(app, connect, load_user):
    global _connect, _load_user
    _connect, _load_user = connect, load_user
    app.json = JSON(app)
    app.register_blueprint(features_bp)


@features_bp.before_request
def open_db():
    if request.method == "OPTIONS":
        return None
    # autocommit=True: each service starts its own transaction where it needs one.
    g.db = DB(_connect(), "mysql")


@features_bp.teardown_request
def close_db(_exc):
    d = g.pop("db", None)
    if d is not None:
        d.conn.close()


@features_bp.errorhandler(ApiError)
def api_error(e: ApiError):
    return jsonify(e.to_dict()), e.status


@features_bp.errorhandler(mysql.connector.ProgrammingError)
def missing_tables(e):
    # 1146 = table doesn't exist: migration 004 has not been run on this database.
    if getattr(e, "errno", None) == 1146:
        return jsonify({"error": {"code": "MIGRATION_REQUIRED", "message":
                        "This feature needs migration 004 (backend/migrations). Ask the admin to run it."}}), 503
    raise e


def login_required(fn):
    @wraps(fn)
    def wrapper(*a, **kw):
        g.user = _load_user()
        if not g.user:
            raise ApiError(401, "UNAUTHORIZED", "Please sign in.")
        return fn(*a, **kw)
    return wrapper


def body() -> dict:
    data = request.get_json(silent=True)
    if data is None and request.data:
        raise ApiError(400, "INVALID_JSON", "Request body must be JSON.")
    return data or {}


# ---------------------------------------------------------------- alerts

@features_bp.get("/api/alerts")
@login_required
def alerts_list():
    return jsonify(alerts.list_alerts(g.db, g.user["user_id"]))


@features_bp.post("/api/alerts")
@login_required
def alerts_create():
    return jsonify(alerts.create_alert(g.db, g.user["user_id"], body())), 201


@features_bp.get("/api/alerts/<int:aid>")
@login_required
def alerts_get(aid):
    return jsonify(alerts.get_alert(g.db, g.user["user_id"], aid))


@features_bp.patch("/api/alerts/<int:aid>")
@login_required
def alerts_update(aid):
    return jsonify(alerts.update_alert(g.db, g.user["user_id"], aid, body()))


@features_bp.post("/api/alerts/<int:aid>/pause")
@login_required
def alerts_pause(aid):
    return jsonify(alerts.set_paused(g.db, g.user["user_id"], aid, True))


@features_bp.post("/api/alerts/<int:aid>/resume")
@login_required
def alerts_resume(aid):
    return jsonify(alerts.set_paused(g.db, g.user["user_id"], aid, False))


@features_bp.post("/api/alerts/<int:aid>/reactivate")
@login_required
def alerts_reactivate(aid):
    # Re-arms a TRIGGERED or EXPIRED alert with its current settings and a fresh baseline.
    a = alerts.get_alert(g.db, g.user["user_id"], aid)
    keep = ("alert_type", "company_id", "target_value", "reference_period", "notification_preference", "description")
    return jsonify(alerts.update_alert(g.db, g.user["user_id"], aid, {**{k: a[k] for k in keep}, "alert_status": "ACTIVE"}))


@features_bp.delete("/api/alerts/<int:aid>")
@login_required
def alerts_delete(aid):
    alerts.delete_alert(g.db, g.user["user_id"], aid)
    return "", 204


@features_bp.post("/api/admin/alerts/evaluate")
@login_required
def alerts_evaluate():
    if "admin" not in g.user["roles"]:
        raise ApiError(403, "FORBIDDEN", "Admin only.")
    return jsonify(alerts.evaluate_alerts(g.db))


# ---------------------------------------------------------- notifications

@features_bp.get("/api/notifications")
@login_required
def notif_list():
    a = request.args
    return jsonify(alerts.list_notifications(g.db, g.user["user_id"], unread_only=a.get("unread") == "1",
                                             limit=a.get("limit", 50), after_id=a.get("after_id")))


@features_bp.post("/api/notifications/<int:nid>/read")
@login_required
def notif_read(nid):
    alerts.mark_read(g.db, g.user["user_id"], nid)
    return jsonify({"ok": True})


@features_bp.post("/api/notifications/read-all")
@login_required
def notif_read_all():
    return jsonify({"ok": True, "updated": alerts.mark_read(g.db, g.user["user_id"])})


# ---------------------------------------------------------- competitions

@features_bp.get("/api/competitions")
@login_required
def comp_list():
    return jsonify(competitions.list_competitions(g.db, g.user))


@features_bp.post("/api/competitions")
@login_required
def comp_create():
    return jsonify(competitions.create_competition(g.db, g.user, body())), 201


@features_bp.post("/api/competitions/join-by-code")
@login_required
def comp_join_code():
    return jsonify(competitions.join_by_code(g.db, g.user, body().get("invitation_code"))), 201


@features_bp.get("/api/competitions/<int:cid>")
@login_required
def comp_get(cid):
    return jsonify(competitions.get_competition(g.db, g.user, cid))


@features_bp.post("/api/competitions/<int:cid>/join")
@login_required
def comp_join(cid):
    return jsonify(competitions.join(g.db, g.user, cid, body().get("invitation_code"))), 201


@features_bp.post("/api/competitions/<int:cid>/invitation-code")
@login_required
def comp_code(cid):
    return jsonify(competitions.regenerate_code(g.db, g.user, cid))


@features_bp.get("/api/competitions/<int:cid>/leaderboard")
@login_required
def comp_leaderboard(cid):
    competitions.get_competition(g.db, g.user, cid)  # visibility check
    return jsonify(competitions.leaderboard(g.db, cid))


@features_bp.get("/api/competitions/<int:cid>/portfolio")
@login_required
def comp_portfolio(cid):
    return jsonify(competitions.portfolio(g.db, g.user, cid))


@features_bp.post("/api/competitions/<int:cid>/trades")
@login_required
def comp_trade(cid):
    b = body()
    return jsonify(competitions.trade(g.db, g.user, cid, b.get("company_id"), b.get("side"), b.get("quantity"))), 201


@features_bp.post("/api/competitions/<int:cid>/trades/preview")
@login_required
def comp_trade_preview(cid):
    """Same answer shape as POST /api/portfolio/trades/preview, for a competition portfolio.
    Nothing is written; the trade route re-checks everything when the order is placed."""
    b = body()
    side, company_id, qty = str(b.get("side") or "").upper(), b.get("company_id"), b.get("quantity")
    if side not in ("BUY", "SELL"):
        raise ApiError(400, "INVALID_TRADE_SIDE", "Trade side must be BUY or SELL")
    if isinstance(qty, bool) or not isinstance(qty, int) or qty <= 0:
        raise ApiError(400, "INVALID_QUANTITY", "Quantity must be a positive whole number")
    pid = competitions.portfolio_id_for(g.db, g.user, cid)
    L = ledger.COMPETITION
    quote = market.latest_quotes(g.db, [company_id]).get(int(company_id)) if isinstance(company_id, int) else None
    if not quote:
        raise ApiError(404, "COMPANY_NOT_FOUND", "No price is stored for this company.")
    now = utcnow()
    price = ledger.money(quote["current_price"])
    cash = ledger.money(g.db.one(f"SELECT cash_balance FROM {L.accounts} WHERE {L.acct_id} = ?", (pid,))["cash_balance"])
    lots = g.db.q(f"SELECT lot_id, purchase_price, remaining_quantity, purchase_timestamp FROM {L.lots} "
                  f"WHERE {L.acct_id} = ? AND company_id = ? AND remaining_quantity > 0 "
                  "ORDER BY purchase_timestamp, lot_id", (pid, company_id))
    held = sum(int(l["remaining_quantity"]) for l in lots)
    total = ledger.money(price * qty)
    warnings, allocations, realized = [], [], None
    stale = not market.is_fresh(quote, now)
    if stale:
        warnings.append("The stock price is outdated. Trading is currently unavailable.")
    if side == "BUY" and total > cash:
        warnings.append("Insufficient virtual cash balance.")
    if side == "SELL":
        if qty > held:
            warnings.append("You do not own enough shares to complete this sale.")
        else:
            left, realized = qty, ledger.money(0)
            for l in lots:
                if not left:
                    break
                take = min(left, int(l["remaining_quantity"]))
                pp = ledger.money(l["purchase_price"])
                cost, proceeds = ledger.money(pp * take), ledger.money(price * take)
                remaining = int(l["remaining_quantity"]) - take
                allocations.append({"lot_id": l["lot_id"], "purchase_timestamp": l["purchase_timestamp"], "quantity": take,
                                    "purchase_price": pp, "sell_price": price, "cost_basis": cost,
                                    "realized_pl": proceeds - cost, "remaining_quantity": remaining,
                                    "lot_status": "CLOSED" if remaining == 0 else "PARTIALLY_SOLD"})
                realized += proceeds - cost
                left -= take
    return jsonify({"side": side, "company_id": company_id, "ticker": quote["ticker"], "quantity": qty,
                    "price_per_share": price, "estimated_total": total, "quote_time": quote["last_updated"],
                    "quote_stale": stale, "cash_available": cash, "shares_held": held, "allocations": allocations,
                    "estimated_realized_pl": realized, "warnings": warnings, "source": "server"})


@features_bp.get("/api/competitions/<int:cid>/transactions")
@login_required
def comp_transactions(cid):
    return jsonify(ledger.list_transactions(g.db, ledger.COMPETITION, competitions.portfolio_id_for(g.db, g.user, cid)))


@features_bp.get("/api/competitions/<int:cid>/lots")
@login_required
def comp_lots(cid):
    return jsonify(ledger.list_lots(g.db, ledger.COMPETITION, competitions.portfolio_id_for(g.db, g.user, cid)))


@features_bp.get("/api/competitions/<int:cid>/lots/<int:lot_id>")
@login_required
def comp_lot(cid, lot_id):
    return jsonify(ledger.lot_detail(g.db, ledger.COMPETITION, competitions.portfolio_id_for(g.db, g.user, cid), lot_id))
